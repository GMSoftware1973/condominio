// Completar con los datos del proyecto de Firebase (Configuración del proyecto → Tus apps → Web)
export const firebaseConfig = {
  apiKey: "AIzaSyC3FE06gKAci9LxQKB76e8xRDDtQeVrYsw",
  authDomain: "condomini-13f63.firebaseapp.com",
  projectId: "condomini-13f63",
  storageBucket: "condomini-13f63.firebasestorage.app",
  messagingSenderId: "314624783446",
  appId: "1:314624783446:web:f6cb2b1b813100fe57f7f7"
};

// Cloud Messaging → Certificados push web → clave pública (par de claves)
export const VAPID_KEY = "BJ5AXm2cteejlBeGkYLy5hQzgqvYzq8HkJaKrCd9r0OKzumq6xlqHMohua6cVzB_1_mWsy7GvE1tLD_gQJ4cPt4";

// Nombre por defecto (se puede cambiar desde Configuración en la app)
export const NOMBRE = "Condominio";

// NO cambiar después de crear las casas: deben coincidir con netlify/functions/api.js
export const DOMINIO = "condominio.local";
export const SUFIJO_PIN = "#cdm";
