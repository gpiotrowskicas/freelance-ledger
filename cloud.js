// Firebase back end: sign-in, database (works offline, syncs later) and receipt storage.
import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js';
import { getAuth, onAuthStateChanged, createUserWithEmailAndPassword, signInWithEmailAndPassword, signOut as fbSignOut, sendPasswordResetEmail }
  from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js';
import { initializeFirestore, persistentLocalCache, persistentMultipleTabManager, doc, setDoc, updateDoc, deleteDoc, getDoc, onSnapshot, collection, query, where }
  from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js';
import { getStorage, ref, uploadBytes, getDownloadURL, deleteObject } from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-storage.js';
import { FIREBASE_CONFIG } from './config.js';

const app = initializeApp(FIREBASE_CONFIG);
const auth = getAuth(app);
const db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });
const storage = getStorage(app);
storage.maxUploadRetryTime = 60_000;    // give up (and show an error) after 1 minute instead of 10
storage.maxOperationRetryTime = 30_000;
const clean = o => JSON.parse(JSON.stringify(o)); // Firestore rejects undefined values
const newId = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));

export const onAuth = cb => onAuthStateChanged(auth, u => cb(u ? { uid: u.uid, email: u.email } : null));
export const signUp = (email, pass) => createUserWithEmailAndPassword(auth, email, pass);
export const signIn = (email, pass) => signInWithEmailAndPassword(auth, email, pass);
export const signOut = () => fbSignOut(auth);
export const resetPassword = email => sendPasswordResetEmail(auth, email);

export const watchProfile = (uid, cb) =>
  onSnapshot(doc(db, 'users', uid), s => cb(s.exists() ? { uid, ...s.data() } : null), err => cb(null, err));
export const saveProfile = (uid, patch) => setDoc(doc(db, 'users', uid), clean(patch), { merge: true });

const entriesCol = fid => collection(db, 'users', fid, 'entries');
export const watchEntries = (fid, cb) => onSnapshot(entriesCol(fid), s => cb(s.docs.map(d => d.data())), err => cb([], err));
export const watchPending = (fid, cb) => onSnapshot(query(entriesCol(fid), where('status', '==', 'submitted')), s => cb(s.size), () => cb(0));
// Note: with offline support these promises resolve only once the server confirms, so the UI never waits on them.
export const putEntry = (fid, e) => setDoc(doc(db, 'users', fid, 'entries', e.id), clean(e));
export const patchEntry = (fid, id, patch) => updateDoc(doc(db, 'users', fid, 'entries', id), clean(patch));
export const removeEntry = (fid, id) => deleteDoc(doc(db, 'users', fid, 'entries', id));

export async function uploadReceipt(fid, eid, blob, type, name) {
  const id = newId();
  const path = `receipts/${fid}/${eid}/${id}.${type === 'application/pdf' ? 'pdf' : 'jpg'}`;
  await uploadBytes(ref(storage, path), blob, { contentType: type });
  return { id, path, type, name };
}
export const receiptUrl = path => getDownloadURL(ref(storage, path));
export const deleteReceipt = path => deleteObject(ref(storage, path)).catch(() => {});

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const genCode = () => Array.from({ length: 6 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join('');
export async function claimAccountantCode(uid, name) {
  for (let i = 0; i < 6; i++) {
    const code = genCode();
    const r = doc(db, 'accountantCodes', code);
    if ((await getDoc(r)).exists()) continue;
    await setDoc(r, { uid, name });
    return code;
  }
  throw new Error('Could not create a code. Try again.');
}
export const updateAccountantCode = (code, name) => setDoc(doc(db, 'accountantCodes', code), { name }, { merge: true });
export async function lookupAccountantCode(code) {
  const s = await getDoc(doc(db, 'accountantCodes', code.toUpperCase().replace(/\s/g, '')));
  return s.exists() ? s.data() : null;
}
export const watchClients = (uid, cb) =>
  onSnapshot(query(collection(db, 'users'), where('accountantIds', 'array-contains', uid)), s => cb(s.docs.map(d => ({ uid: d.id, ...d.data() }))), err => cb([], err));

// Client invites: an accountant adds a client by email; the client accepts in the app.
const inviteId = (acct, email) => `${acct}_${email.replace(/\//g, '_')}`;
export const inviteClient = (acct, name, email) =>
  setDoc(doc(db, 'invites', inviteId(acct, email)), { email, accountantUid: acct, accountantName: name || 'Accountant', createdAt: Date.now() });
const watchInvites = (field, value, cb) =>
  onSnapshot(query(collection(db, 'invites'), where(field, '==', value)), s => cb(s.docs.map(d => ({ id: d.id, ...d.data() }))), err => cb([], err));
export const watchSentInvites = (uid, cb) => watchInvites('accountantUid', uid, cb);
export const watchMyInvites = (email, cb) => watchInvites('email', email, cb);
export const deleteInvite = id => deleteDoc(doc(db, 'invites', id));

// Emailed receipts: the receipts mailbox script adds these; the freelancer matches or dismisses them.
export const watchInbox = (uid, cb) =>
  onSnapshot(collection(db, 'users', uid, 'inbox'), s => cb(s.docs.map(d => ({ id: d.id, ...d.data() }))), err => cb([], err));
export const deleteInboxItem = (uid, id) => deleteDoc(doc(db, 'users', uid, 'inbox', id));
