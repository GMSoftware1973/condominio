# Condominio – Expensas (fase 1)

PWA en Netlify + Firebase (Auth + Firestore) + una función de Netlify (`netlify/functions/api.js`) para crear casas, resetear PINs y enviar notificaciones push.

## Estructura
```
public/            sitio (index.html, app.js, calc.js, config.js, sw.js, styles.css, manifest, íconos)
netlify/functions/api.js   función con firebase-admin
firestore.rules    reglas de seguridad de Firestore
netlify.toml, package.json
```

## Puesta en marcha

1. **Firebase** (proyecto nuevo, plan Spark gratis alcanza):
   - Authentication → Método de acceso → habilitar **Correo electrónico/contraseña**.
   - Firestore Database → Crear base de datos (modo producción) → pestaña Reglas → pegar `firestore.rules` → Publicar.
2. **Config web**: Configuración del proyecto → Tus apps → Web (`</>`) → copiar el objeto a `public/config.js` (`firebaseConfig`).
3. **Clave push**: Configuración del proyecto → Cloud Messaging → Certificados push web → Generar par de claves → copiar la clave pública a `VAPID_KEY` en `public/config.js`.
4. **Cuenta de servicio**: Configuración del proyecto → Cuentas de servicio → Generar nueva clave privada (JSON). En Netlify → Site configuration → Environment variables, una sola variable:
   - `FB_SERVICE_ACCOUNT` = el contenido **completo** del archivo JSON (abrirlo con el Bloc de notas, Ctrl+A, Ctrl+C, pegar). Marcarla como secreta.
   - (Alternativa: `FB_PROJECT_ID`, `FB_CLIENT_EMAIL`, `FB_PRIVATE_KEY` por separado.)
   - No subir ese JSON al repo.
5. **Usuario administrador** (una sola vez, en la consola de Firebase):
   - Authentication → Agregar usuario: `admin@condominio.local` + contraseña (mín. 6 caracteres). Copiar el UID.
   - Firestore → Iniciar colección `usuarios` → ID del documento = ese UID → campo `rol` (string) = `admin`.
6. **Deploy**: subir el repo a Netlify (publish `public`, funciones se detectan solas; instala `firebase-admin` desde `package.json`).
7. **Entrar** con usuario `ADMIN` y la contraseña del paso 5:
   - Más → Configuración: nombre, mes de inicio (corte), saldo inicial del banco, expensa 550 → Guardar.
   - Más → Casas y PINs → Crear casas 1 a 19 → **anotar los PINs** (no se vuelven a mostrar) → cargar titular y deuda inicial de cada casa (💾).
   - Más → Activar avisos en este dispositivo.
8. **Repartir** a cada casa: link + usuario (`CASA7`) + PIN.
   - Android: abrir en Chrome → "Instalar app". Ahí aparece en el menú Compartir del banco.
   - iPhone: Safari → Compartir → "Agregar a inicio" y abrir desde el ícono (necesario para avisos; Compartir desde el banco no existe en iPhone).

## Notas
- `DOMINIO` y `SUFIJO_PIN` deben ser iguales en `public/config.js` y en `api.js`. No cambiarlos después de crear las casas.
- La deuda se calcula: deuda inicial + expensa de cada mes desde el inicio (+ cuotas extraordinarias) − pagos aprobados. Los pagos cubren primero lo más viejo.
- Si cambia el valor de la expensa: Configuración → "+ Cambio de valor" con el mes desde el que rige.
- 🔑 en Casas genera PIN nuevo, cierra la sesión anterior y corta los avisos del dispositivo anterior (útil si se vende una casa).
- Los comprobantes se guardan comprimidos (~150 KB) dentro de Firestore: no hace falta Firebase Storage ni plan Blaze.
- Conciliación: Más → Conciliar con el banco → subir el .xls del Banco Mercantil tal cual. Cada movimiento se guarda una vez (Cod. Bca.), se empareja solo lo seguro (misma casa + mismo monto + fecha cercana) y el resto se resuelve a mano. El sistema aprende el CI/nombre de quien deposita (→ casa) y el beneficiario de cada débito (→ categoría).
- Al actualizar desde una versión anterior: volver a publicar `firestore.rules` (colecciones `banco` y `avisos`).
- **Operadores** (Más → Usuarios operadores): usuario + contraseña propios. Pueden registrar gastos (y anular los que aún no se conciliaron), crear categorías nuevas, registrar pagos manuales y enviar avisos. No pueden aprobar comprobantes, conciliar, tocar casas/PINs ni la configuración: lo controlan `firestore.rules` y la función `api.js`, no solo la pantalla. Entran escribiendo su usuario (ej. `tesorero`) y su contraseña.
- **Descartar una conciliación** (Más → Conciliar con el banco → abajo de todo): borra los movimientos importados, el saldo del extracto y lo creado desde ese extracto; los pagos y gastos cargados a mano vuelven a "aprobado"/"registrado".
- Al actualizar a la versión con operadores: volver a publicar `firestore.rules`.
- Avisos: Más → Enviar aviso (todas / con deuda / elegir casas). Los copropietarios los ven en la pestaña Avisos y reciben push.
