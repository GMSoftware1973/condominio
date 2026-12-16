# Condominio – Expensas

PWA en Netlify + Firebase (Auth + Firestore) + una función de Netlify (`netlify/functions/api.js`) para crear casas, resetear PINs y enviar notificaciones push.

## Actualización para instalaciones existentes

1. Desplegar juntos el sitio y las funciones de esta rama. Publicar las reglas de `firestore.rules` en el mismo mantenimiento y recargar la aplicación en los dispositivos. Las reglas antiguas impiden guardar el historial y los cierres. Los clientes antiguos solicitan comprobantes de otras casas y dejan de funcionar con las reglas nuevas.
2. Antes de registrar operaciones, entrar como administrador en **Más → Historial y respaldo** y descargar el JSON. Hacerlo sin cambios simultáneos porque la exportación recorre las colecciones en páginas. Guardarlo de forma privada. Incluye las imágenes almacenadas y los perfiles, excluye tokens, contraseñas y cuentas de Firebase Auth. La recuperación requiere importar los datos con herramientas administrativas.
3. Si aparece **Separar datos privados**, ejecutarlo tras el respaldo. Mueve identificadores antiguos de casas y beneficiarios a titulares privados y divide los recordatorios históricos con saldos de varias casas. Hasta entonces esos datos antiguos siguen teniendo la visibilidad anterior para los miembros con acceso a esos documentos.
4. Revisar el saldo inicial y las deudas al corte. Las operaciones anteriores al mes inicial y las posteriores a hoy quedan fuera de los cálculos. La deuda pública se identifica por casa. Los propietarios reciben el detalle de sus propios comprobantes y consultan los importes aprobados del resto al abrir el resumen o los reportes.
5. Probar una casa, un operador y el administrador en un entorno de prueba antes de usar datos reales. Verificar acceso a avisos, registro y aprobación de pagos, conciliación y publicación de dos versiones de un mes. El historial empieza con la actualización y cubre operaciones realizadas desde la app. No registra cambios directos de consola.

## Finalizar las pruebas una sola vez

En **Más → Configuración → Finalizar pruebas e iniciar administración real**, el administrador puede consultar los recuentos sin modificar la base. Descargá el respaldo y guardalo en privado. Usá esta función únicamente si todos los movimientos son ficticios. Evitá las cargas simultáneas y cerrá las demás pestañas antes de confirmar.

Ingresá el primer mes real, el saldo bancario anterior al inicio de ese mes y la expensa por casa. La app solicita una frase, la contraseña de administrador y una confirmación final. La contraseña se verifica con Firebase Authentication. La función de Netlify vuelve a comprobar el rol, la sesión reciente, las 19 casas y la revisión de los datos.

El inicio reemplaza la configuración financiera de prueba y elimina en una sola transacción los movimientos, comprobantes, imágenes, extractos, asociaciones bancarias, avisos, informes, cierres e historial ficticios. Se conservan las casas, los titulares registrados, las cuentas y sus accesos, el nombre del condominio y las categorías guardadas. El historial nuevo comienza con la constancia del inicio. Si la operación supera los límites de Firestore, no se aplica parcialmente.

Después del inicio, revisá las deudas iniciales en **Más → Casas**. Quedan en cero por defecto. Usá importes negativos para saldos a favor. Verificá el saldo general y reactivá los recordatorios cuando corresponda. Las opciones de limpieza dejan de aparecer.

La prueba de integración requiere un emulador de Firestore vacío en 127.0.0.1:18675 para el proyecto demo-inicio-19 y el SDK de administración instalado. Con `FIRESTORE_EMULATOR_HOST=127.0.0.1:18675`, ejecutá `node --test tests/inicio-real.test.cjs`. Sin ese valor se omite la prueba de integración.

## Cierres y comprobaciones

- En **Reportes → Informes mensuales**, revisar la vista previa, las diferencias bancarias, las operaciones sin verificar, las deudas y los gastos sin respaldo. El mes en curso produce un avance. El cierre conserva una foto del informe, permite cargar ajustes posteriores y exige motivo para publicar una corrección. Las versiones anteriores quedan disponibles. Los pendientes se muestran como advertencias y no impiden publicar.
- Un saldo coincidente solo figura como conciliado cuando también se verificaron los vínculos al corte indicado. Los movimientos ignorados cuentan como pendientes de verificar. Se guarda el último corte de cada mes importado a partir de esta actualización. Un extracto que abarca varios meses aporta el corte de su última fecha.
- En un gasto sin respaldo, el administrador puede adjuntar una factura desde el detalle. Las imágenes de gastos son visibles para todos. Ocultar datos sensibles antes de subirlas.
- Pruebas locales con Node 24 mediante `npm test` o `node --test tests/calc.test.mjs tests/recordatorio.test.cjs`. La prueba opcional `node tests/interfaz.cjs` utiliza Playwright y Chrome instalados en el entorno de desarrollo, con Firebase y las funciones simulados. No accede a producción ni instala dependencias en el sitio.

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
- La deuda se calcula: deuda inicial + expensa de cada mes desde el inicio (+ cuotas extraordinarias) − pagos aprobados. Los pagos dirigidos cubren la cuota elegida y el resto se aplica en orden cronológico, con la expensa antes de las extraordinarias del mismo mes.
- Si cambia el valor de la expensa: Configuración → "+ Cambio de valor" con el mes desde el que rige.
- 🔑 en Casas genera PIN nuevo, cierra la sesión anterior y corta los avisos del dispositivo anterior (útil si se vende una casa).
- Los comprobantes se guardan comprimidos (~150 KB) dentro de Firestore: no hace falta Firebase Storage ni plan Blaze.
- Conciliación: Más → Conciliar con el banco → subir el .xls del Banco Mercantil tal cual. Cada movimiento se guarda una vez (Cod. Bca.), se emparejan coincidencias únicas en ambos sentidos por monto y fecha cercana, con casa identificada por glosa o CI en los ingresos y el resto se resuelve a mano. El sistema aprende el CI/nombre de quien deposita (→ casa) y el beneficiario de cada débito (→ categoría).
- Al actualizar desde una versión anterior: volver a publicar `firestore.rules` (colecciones `banco` y `avisos`).
- **Operadores** (Más → Usuarios operadores): usuario + contraseña propios. Pueden registrar gastos (y anular los que aún no se conciliaron), crear categorías nuevas, registrar pagos manuales y enviar avisos. No pueden aprobar comprobantes, conciliar, tocar casas/PINs ni la configuración: lo controlan `firestore.rules` y la función `api.js`, no solo la pantalla. Entran escribiendo su usuario (ej. `tesorero`) y su contraseña.
- **Descartar una conciliación** (Más → Conciliar con el banco → abajo de todo): borra los movimientos importados, el saldo del extracto y lo creado desde ese extracto; los pagos y gastos cargados a mano vuelven a "aprobado"/"registrado".
- Al actualizar a la versión con operadores: volver a publicar `firestore.rules`.
- Avisos: Más → Enviar aviso (todas / con deuda / elegir casas). Los copropietarios los ven en la pestaña Avisos y reciben push.
- **Recordatorio automático de pago** (`netlify/functions/recordatorio.js`, horario en `netlify.toml`): el día 1 y el 15 a las 9:00 (hora de Bolivia) avisa por push solo a las casas con deuda (incluye la expensa del mes en curso) y deja un aviso individual por casa. Se apaga en Más → Configuración. Para probarlo: Netlify → Functions → `recordatorio` → "Run now" (no se repite el mismo día). Usa las mismas variables de entorno que `api.js`.
- **Informe mensual en PDF** (Reportes → Informes mensuales, solo el admin publica): elegir el mes → Vista previa → Publicar. Al publicar se guardan los números de ese momento dentro del aviso, se notifica a todas las casas y el aviso trae "Descargar PDF". El PDF se arma en el dispositivo (jsPDF desde cdnjs). Republicar conserva las versiones anteriores.
- **Instalar app**: botón en el encabezado y en la pantalla de entrada mientras la app no está instalada. En Android/Chrome abre el diálogo de instalación; en iPhone muestra los pasos de "Agregar a inicio".
- **CI y nombres por casa** (Más → Casas): una o varias personas por casa con nombre y CI; se guardan en la colección `titulares`, que solo ve el administrador. Se muestra lo aprendido del banco con ✕ para corregirlo. Sugerencia de casa al conciliar: 1) número de casa en la glosa/descripción, 2) CI registrado, 3) nombre registrado (en cualquier orden, cortado o sin Ñ), 4) lo aprendido de conciliaciones anteriores.
- Al actualizar a la versión con CI/nombres: volver a publicar `firestore.rules` (colección `titulares`).
