# Losan: Zoho y respaldo

Organización verificada en la sesión de CRM: `951376372`. Pipeline: `Ventas All on X`
(`7738629000000708118`), etapa inicial `Consideración`. Responsable de ambos registros:
`mariabarrera@odcsanantonio.com`. La invitación aparecía pendiente en CRM Plus al preparar
la conexión. El servidor verifica que ese usuario esté activo antes de crear registros.

## Estado de activación

La función `losan-delivery`, la cola privada y el disparador de cada minuto están
desplegados en el Supabase independiente de Losan (`vnxwixupvydxqpncmabe`). Zoho ya autorizó
el cliente propio de Losan y la configuración está activada. El refresh token y el cliente
se guardan cifrados en Vault. La API confirma a María como usuaria activa con ID
`7738629000000739001`; aún tiene `confirm:false` hasta aceptar su invitación.
Los campos únicos están creados y el registro ficticio `PRUEBA-LOSAN-ZOHO-20261216`
ya creó el lead `7738629000000744009` y la oportunidad `7738629000000746001`.
Se verificaron propietario, identificador, pipeline y etapa por lectura de la API.
La respuesta real devuelve Pipeline como texto; se valida el nombre exacto, o el ID
cuando la API entrega un objeto. No se han enviado pacientes históricos.

Google Sheets está autorizado y activo. Se creó el proyecto privado
`Losan Smile Backup` (`triple-water-518003-r0`, número `242893537268`) bajo
`lilianaferro@gmail.com` y se habilitó la API de Sheets. Se creó la cuenta
`losan-smile-backup@triple-water-518003-r0.iam.gserviceaccount.com`, ID
`101426081799133012391`, sin añadir roles IAM sobre otros recursos. Se concedió edición
exclusivamente en la hoja de Losan y sin enviar invitaciones por correo.
La clave `059eae118afa02cb99b3801234bbfbc7ea3bb23f` se importó desde el archivo que
guardó la administradora en Descargas. Su JSON privado está cifrado en Vault, como
`google_service_account` dentro de `losan_delivery_config`; no está en el repositorio,
la landing ni las celdas. Se verificaron tipo, proyecto, email e ID de clave antes de
importar, preservando la autorización de Zoho existente.

Prueba en producción confirmada: el servidor copió `PRUEBA-LOSAN-ZOHO-20261216` en la
fila 2 de `Landing Smile`, con 18 columnas y ambos IDs de Zoho conservados como texto.
La base registró `sheet_synced` el `2026-12-17T03:59:06.181740Z`, en el primer intento,
sin incidencias. La lectura independiente de Google Sheets confirmó el ID del registro,
los IDs de lead y oportunidad, responsable, pipeline y etapa. La tarea comprueba la cola
cada minuto y solo respalda registros ya confirmados en Zoho.

Hoja nativa creada y privada: https://docs.google.com/spreadsheets/d/1ZK59E9E42L5e3C0N23DwCggMo9hhxrPWtr37HeEKqAA/edit
Pestaña `Landing Smile`, ID `2127604530`. Encabezados definidos en `HEADERS` de `delivery.mjs`.

## Autorizar Zoho

Crear un cliente propio de Losan en https://api-console.zoho.com/ desde la sesión del cliente.
No reutilizar el cliente ni los tokens de ODC. Scopes necesarios:

```
ZohoCRM.modules.leads.CREATE,ZohoCRM.modules.leads.READ,ZohoCRM.modules.deals.CREATE,ZohoCRM.modules.deals.READ,ZohoCRM.users.READ,ZohoCRM.org.READ,ZohoCRM.settings.fields.READ,ZohoCRM.settings.fields.CREATE,ZohoSearch.securesearch.READ
```

El permiso `settings.fields.CREATE` se usa únicamente durante la preparación para crear
en Leads y Deals el campo de texto único descrito en `fields.json`. Comprobar su API name
exacto `Losan_Submission_ID`. No crear un segundo campo si ya existe. El worker no modifica
campos, propietarios o etapas de registros existentes. Puede retirarse el permiso CREATE
de campos al emitir la credencial definitiva, después de crear los campos.

Intercambiar el grant en `https://accounts.zoho.com/oauth/v2/token` con el cliente de Losan
para obtener un refresh token. Guardar `client_id`, `client_secret` y `refresh_token` en el
JSON cifrado de Vault `losan_delivery_config`. Nunca en Git, HTML, celdas o mensajes.
Confirmar por API organización, usuario activo, nombres de campo y pipeline antes de activar.
La función admite modo `setup`, autenticado por `x-worker`, que intercambia el grant
dentro del servidor, verifica la organización, guarda el refresh token cifrado y crea
solo los dos campos de control faltantes. El RPC de actualización es privado al rol de
servidor y admite exclusivamente los resultados de autorización. Modo `inspect` permite
verificar IDs, propietario, pipeline y etapa sin devolver contactos ni credenciales.

## Autorizar Google Sheets

El worker soporta una cuenta de servicio de Google con la API de Sheets habilitada.
Compartir exclusivamente la hoja indicada con el email de esa cuenta como editora,
sin hacer público el documento. Guardar el JSON de la cuenta como objeto
`google_service_account` dentro de `losan_delivery_config`. `spreadsheet_id` ya está fijado.
El worker pide un token de corta duración con scope `spreadsheets` y utiliza modo RAW,
así teléfonos e IDs no pierden precisión y los textos del visitante no se ejecutan como fórmulas.
No depende de Apps Script ni de mantener el navegador abierto.

## Flujo y recuperación

Cada INSERT consentido crea una entrada de cola. Los reenvíos del mismo `lead_id` ya se
deduplican en `submit_lead` y no crean otra entrada. Un bloqueo global evita ejecuciones
simultáneas. El servidor valida la organización y a María, crea Lead y Deal usando el
identificador único, persiste cada ID inmediatamente, y relee propietario/pipeline/etapa.
Solo entonces marca Zoho como confirmado y habilita el respaldo. Los fallos de Google
tienen su propia cola y nunca recrean los registros de CRM. La fila del Sheet se busca
por ID y se releen los IDs de Zoho tras escribir; los reintentos actualizan la misma fila.
No cambiar los encabezados ni introducir IDs duplicados en la pestaña de respaldo.

Incidencias: `losan_private.delivery_queue.crm_issue` / `sheet_issue`. Los leases tienen
vencimiento y los fallos reintentan con espera creciente de hasta 120 minutos. El token
interno `losan_worker` también vive en Vault; las llamadas públicas sin él responden 401.
Los roles públicos no pueden ejecutar el RPC interno ni leer colas, leads o credenciales.

Verificación local: `node --test tests/delivery.test.mjs`. Después de autorizar, activar
`enabled:true` y enviar un único registro ficticio por la landing para comprobar ambas
creaciones en Zoho y su respaldo. No considerar la conexión activa hasta esa prueba.
