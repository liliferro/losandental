# Losan: Zoho y respaldo

Organización verificada en la sesión de CRM: `951376372`. Pipeline: `Ventas All on X`
(`7738629000000708118`), etapa inicial `Consideración`. Responsable de ambos registros:
`mariabarrera@odcsanantonio.com`. La invitación aparecía pendiente en CRM Plus al preparar
la conexión. El servidor verifica que ese usuario esté activo antes de crear registros.

## Estado de activación

La función `losan-delivery`, la cola privada y el disparador de cada minuto están
desplegados en el Supabase independiente de Losan (`vnxwixupvydxqpncmabe`). La configuración
empieza con `enabled:false`. Faltan autorizar el cliente de Zoho y la escritura automática
en Google Sheets. No se han enviado pacientes reales ni se han importado los tres registros
históricos existentes. Las pruebas de base se ejecutaron dentro de una transacción revertida.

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
