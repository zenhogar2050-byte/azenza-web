import { initializeApp } from 'firebase/app';
import { getFirestore, collection, addDoc, setDoc, serverTimestamp, query, orderBy, getDocs, doc, updateDoc, deleteDoc, limit, where, runTransaction, getDoc, getDocFromServer } from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);

export const collections = {
  ORDERS: 'orders',
  SETTINGS: 'settings',
  WHATSAPP_LEADS: 'whatsapp_leads'
};

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: null,
      email: null,
      emailVerified: null,
      isAnonymous: null,
      tenantId: null,
      providerInfo: []
    },
    operationType,
    path
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

if (typeof window !== 'undefined') {
  testConnection();
}

/**
 * Obtiene y aumenta el contador consecutivo de pedidos de forma atómica.
 */
export async function getNextOrderTicket(): Promise<string> {
  const counterRef = doc(db, collections.SETTINGS, 'counters');
  
  try {
    const nextTicket = await runTransaction(db, async (transaction) => {
      const counterDoc = await transaction.get(counterRef);
      
      let currentNumber = 1014; // Valor inicial actualizado según reporte del cliente (PO-1014)
      
      if (counterDoc.exists()) {
        currentNumber = counterDoc.data().lastOrderNumber || 1014;
      }
      
      const nextNumber = currentNumber + 1;
      transaction.set(counterRef, { lastOrderNumber: nextNumber }, { merge: true });
      
      return `PO-${nextNumber}`;
    });
    
    return nextTicket;
  } catch (error) {
    console.error('Error al generar ticket consecutivo:', error);
    // Fallback aleatorio por si falla Firebase (para no detener la venta)
    return `PO-${Math.floor(100000 + Math.random() * 900000)}`;
  }
}

/**
 * Obtiene el valor actual del contador sin incrementarlo
 */
export async function getCurrentCounterValue(): Promise<number> {
  const counterRef = doc(db, collections.SETTINGS, 'counters');
  const docSnap = await getDoc(counterRef);
  if (docSnap.exists()) {
    return docSnap.data().lastOrderNumber || 1014;
  }
  return 1014;
}

/**
 * Actualiza manualmente el valor del contador
 */
export async function updateCounterValue(newValue: number): Promise<boolean> {
  try {
    const counterRef = doc(db, collections.SETTINGS, 'counters');
    await setDoc(counterRef, { lastOrderNumber: newValue }, { merge: true });
    return true;
  } catch (error) {
    console.error('Error updating counter:', error);
    return false;
  }
}

// Función para limpiar datos antes de enviar a Firebase (Firestore no acepta undefined)
function sanitizeData(obj: any): any {
  if (Array.isArray(obj)) {
    return obj.map(v => sanitizeData(v));
  } else if (obj !== null && typeof obj === 'object') {
    return Object.fromEntries(
      Object.entries(obj)
        .filter(([_, v]) => v !== undefined)
        .map(([k, v]) => [k, sanitizeData(v)])
    );
  }
  return obj;
}

export async function saveOrderToFirebase(orderData: any) {
  try {
    const ordersRef = collection(db, collections.ORDERS);
    const sanitized = sanitizeData(orderData);
    
    // Si viene con un ID (caso carrito abandonado para evitar duplicados)
    if (sanitized.id) {
      const orderRef = doc(db, collections.ORDERS, sanitized.id);
      const { id, ...cleanData } = sanitized;
      await setDoc(orderRef, {
        ...cleanData,
        status: cleanData.status || 'abandoned',
        created_at: serverTimestamp()
      }, { merge: true });
      return true;
    }

    // Pedido normal
    await addDoc(ordersRef, {
      ...sanitized,
      status: sanitized.status || 'pending',
      created_at: serverTimestamp()
    });
    return true;
  } catch (error) {
    console.error('Error saving to Firebase:', error);
    return false;
  }
}

export async function getOrdersFromFirebase() {
  try {
    const ordersRef = collection(db, collections.ORDERS);
    // Limitamos a 500 registros para mantener fluidez (aprox 2 meses según volumen)
    const q = query(ordersRef, orderBy('created_at', 'desc'), limit(500));
    const querySnapshot = await getDocs(q);
    return querySnapshot.docs.map(doc => {
      const data = doc.data();
      return {
        ...data,
        id: doc.id,
        // Manejo seguro de la fecha
        created_at: data.created_at && typeof data.created_at.toDate === 'function' 
          ? data.created_at.toDate().toISOString() 
          : new Date().toISOString()
      };
    });
  } catch (error) {
    console.error('Error fetching from Firebase:', error);
    // Si el error es por falta de índice o permisos, damos una pista
    if (error instanceof Error && error.message.includes('permission-denied')) {
      throw new Error('Permisos denegados en Firebase. Verifica las reglas de seguridad.');
    }
    throw error;
  }
}

export async function updateOrderStatusInFirebase(orderId: string, status: string) {
  try {
    const orderRef = doc(db, collections.ORDERS, orderId);
    await updateDoc(orderRef, {
      status,
      updated_at: serverTimestamp()
    });
    return true;
  } catch (error) {
    return false;
  }
}

export async function deleteOrderFromFirebase(orderId: string) {
  try {
    const orderRef = doc(db, collections.ORDERS, orderId);
    await deleteDoc(orderRef);
    return true;
  } catch (error) {
    console.error('Error deleting order:', error);
    return false;
  }
}

export async function clearAllOrdersFromFirebase() {
  try {
    const ordersRef = collection(db, collections.ORDERS);
    const querySnapshot = await getDocs(ordersRef);
    const deletePromises = querySnapshot.docs.map(doc => deleteDoc(doc.ref));
    await Promise.all(deletePromises);
    return true;
  } catch (error) {
    console.error('Error clearing orders:', error);
    return false;
  }
}

export async function updateOrderByTicketNumber(ticketNumber: string, updateData: any) {
  try {
    const ordersRef = collection(db, collections.ORDERS);
    const { where, query, getDocs } = await import('firebase/firestore');
    const q = query(ordersRef, where('ticket_number', '==', ticketNumber));
    const querySnapshot = await getDocs(q);
    
    if (querySnapshot.empty) return false;
    
    const docId = querySnapshot.docs[0].id;
    const orderRef = doc(db, collections.ORDERS, docId);
    await updateDoc(orderRef, {
      ...updateData,
      updated_at: serverTimestamp()
    });
    return true;
  } catch (error) {
    console.error('Error updating by ticket number:', error);
    return false;
  }
}

export type WhatsappContextType = 'product' | 'combo' | 'category' | 'home' | 'other';

export interface WhatsappLeadRecord {
  ref_code: string;
  gclid?: string;
  wbraid?: string;
  gbraid?: string;
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_content?: string;
  utm_term?: string;
  context_type: WhatsappContextType;
  context_name?: string;
  page_path?: string;
  country?: string;
  used: boolean;
  ticket_number?: string;
  created_at?: any;
}

export function normalizeWhatsappRefCode(rawInput: string): string {
  const trimmed = (rawInput || '').trim().toUpperCase();
  const refMatch = trimmed.match(/W-[A-Z0-9_-]{3,28}/);
  if (refMatch) return refMatch[0];
  return trimmed.replace(/^\(?REF:\s*/i, '').replace(/\)$/, '').trim();
}

const truncateSafe = (val: unknown, maxLen: number): string | undefined => {
  if (typeof val !== 'string') return undefined;
  const trimmed = val.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, maxLen);
};

export async function saveWhatsappLeadRef(input: {
  refCode: string;
  gclid?: string;
  wbraid?: string;
  gbraid?: string;
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_content?: string;
  utm_term?: string;
  contextType: WhatsappContextType;
  contextName?: string;
  pagePath?: string;
  country?: string;
}): Promise<boolean> {
  const refCode = normalizeWhatsappRefCode(input.refCode);
  if (!/^[a-zA-Z0-9_-]{3,32}$/.test(refCode)) {
    return false;
  }

  const docPath = `${collections.WHATSAPP_LEADS}/${refCode}`;
  try {
    const payload: Record<string, any> = {
      ref_code: refCode,
      context_type: input.contextType || 'other',
      used: false,
      created_at: serverTimestamp()
    };

    const gclid = truncateSafe(input.gclid, 512);
    const wbraid = truncateSafe(input.wbraid, 512);
    const gbraid = truncateSafe(input.gbraid, 512);
    const utmSource = truncateSafe(input.utm_source, 200);
    const utmMedium = truncateSafe(input.utm_medium, 200);
    const utmCampaign = truncateSafe(input.utm_campaign, 200);
    const utmContent = truncateSafe(input.utm_content, 200);
    const utmTerm = truncateSafe(input.utm_term, 200);
    const contextName = truncateSafe(input.contextName, 200);
    const pagePath = truncateSafe(input.pagePath, 300);
    const country = truncateSafe(input.country, 10);

    if (gclid) payload.gclid = gclid;
    if (wbraid) payload.wbraid = wbraid;
    if (gbraid) payload.gbraid = gbraid;
    if (utmSource) payload.utm_source = utmSource;
    if (utmMedium) payload.utm_medium = utmMedium;
    if (utmCampaign) payload.utm_campaign = utmCampaign;
    if (utmContent) payload.utm_content = utmContent;
    if (utmTerm) payload.utm_term = utmTerm;
    if (contextName) payload.context_name = contextName;
    if (pagePath) payload.page_path = pagePath;
    if (country) payload.country = country;

    await setDoc(doc(db, collections.WHATSAPP_LEADS, refCode), payload);
    return true;
  } catch (error) {
    try {
      handleFirestoreError(error, OperationType.CREATE, docPath);
    } catch {
      return false;
    }
  }
}

export async function getWhatsappLeadByRef(rawCode: string): Promise<WhatsappLeadRecord | null> {
  const refCode = normalizeWhatsappRefCode(rawCode);
  if (!/^[a-zA-Z0-9_-]{3,32}$/.test(refCode)) {
    return null;
  }

  const docPath = `${collections.WHATSAPP_LEADS}/${refCode}`;
  try {
    const snap = await getDoc(doc(db, collections.WHATSAPP_LEADS, refCode));
    if (!snap.exists()) return null;
    const data = snap.data();
    return {
      ref_code: data.ref_code || snap.id,
      gclid: data.gclid || '',
      wbraid: data.wbraid || '',
      gbraid: data.gbraid || '',
      utm_source: data.utm_source || '',
      utm_medium: data.utm_medium || '',
      utm_campaign: data.utm_campaign || '',
      utm_content: data.utm_content || '',
      utm_term: data.utm_term || '',
      context_type: data.context_type || 'other',
      context_name: data.context_name || '',
      page_path: data.page_path || '',
      country: data.country || '',
      used: Boolean(data.used),
      ticket_number: data.ticket_number || '',
      created_at: data.created_at && typeof data.created_at.toDate === 'function'
        ? data.created_at.toDate().toISOString()
        : undefined
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, docPath);
  }
}

export async function markWhatsappLeadUsed(rawCode: string, ticketNumber: string): Promise<boolean> {
  const refCode = normalizeWhatsappRefCode(rawCode);
  if (!/^[a-zA-Z0-9_-]{3,32}$/.test(refCode)) {
    return false;
  }
  const safeTicket = truncateSafe(ticketNumber, 64) || '';
  const docPath = `${collections.WHATSAPP_LEADS}/${refCode}`;
  try {
    await updateDoc(doc(db, collections.WHATSAPP_LEADS, refCode), {
      used: true,
      ticket_number: safeTicket
    });
    return true;
  } catch (error) {
    try {
      handleFirestoreError(error, OperationType.UPDATE, docPath);
    } catch {
      return false;
    }
  }
}
