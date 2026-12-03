// Grava uma foto da família direto no Firebase (meta/fotos), sem deixar a foto no repositório público.
import admin from 'firebase-admin';
const sa = JSON.parse(process.env.FIREBASE_SA || '{}');
const quem = process.env.QUEM, foto = process.env.FOTO || '';
if (!sa.project_id) { console.log('FIREBASE_SA não configurado.'); process.exit(1); }
if (!['p1', 'p2', 'mavie'].includes(quem) || !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(foto) || foto.length > 60000) { console.log('Dados inválidos.'); process.exit(1); }
admin.initializeApp({ credential: admin.credential.cert(sa) });
await admin.firestore().doc('meta/fotos').set({ fotos: { [quem]: foto } }, { merge: true });
console.log('Foto gravada:', quem);
