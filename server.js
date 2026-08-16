// Caso Cero — Club de Investigadores
// Servidor que conecta el botón "Suscribirme" con Mercado Pago (Suscripciones).
//
// Qué hace:
//  1. GET /suscribirse          → muestra una pantalla mínima pidiendo el
//     mail (Mercado Pago exige el mail del suscriptor en el momento de
//     crear la suscripción, no lo pide él solo en su propio checkout).
//     GET /suscribirse/iniciar  → con ese mail, crea la suscripción en
//     Mercado Pago y redirige al cliente a su checkout para autorizar el
//     cobro recurrente.
//  2. POST /webhook/mercadopago → Mercado Pago avisa acá cada vez que la
//     suscripción cambia de estado (autorizada, pausada, cancelada) o cobra
//     una cuota. Por ahora solo lo registramos en los logs (no hace falta
//     más: ver el punto 3).
//  3. GET /admin/suscriptores → un panel simple y protegido con contraseña
//     donde ves la lista completa de suscriptores y su estado, consultada
//     en vivo directo a Mercado Pago (que ya es la fuente de verdad — no
//     hace falta duplicar esa información en ningún otro lado).
//  4. GET/POST /admin/avisar-caso-nuevo → formulario protegido para mandar,
//     con un clic, un mail a todos los suscriptores activos avisando que
//     salió un caso nuevo (usa Resend, resend.com — plan gratis).
//  5. GET /gracias → página a la que Mercado Pago manda al cliente después
//     de autorizar el pago, mostrando el código de descuento del 30%.
//
// No usa base de datos propia ni necesita acceso a la API de Shopify: todo
// el estado de las suscripciones vive en Mercado Pago.

import express from 'express';

const {
  MP_ACCESS_TOKEN,
  PUBLIC_URL,
  SUBSCRIPTION_PRICE = '4990',
  SUBSCRIPTION_NAME = 'Club de Investigadores - Caso Cero',
  SHOPIFY_STORE_URL = 'https://caso-cero-2.myshopify.com',
  ADMIN_PASSWORD,
  RESEND_API_KEY,
  RESEND_FROM_EMAIL = 'Caso Cero <onboarding@resend.dev>',
  DISCOUNT_CODE = 'CLUB30',
  PORT = 3000,
} = process.env;

const BACK_URL_SUCCESS = `${PUBLIC_URL}/gracias`;

function checkEnv() {
  const required = ['MP_ACCESS_TOKEN', 'PUBLIC_URL', 'ADMIN_PASSWORD'];
  const missing = required.filter((k) => !process.env[k]);
  if (missing.length) {
    console.error(`Faltan variables de entorno: ${missing.join(', ')}`);
  }
  if (!RESEND_API_KEY) {
    console.warn('RESEND_API_KEY no configurada — el aviso de casos nuevos por mail no va a funcionar todavía.');
  }
}
checkEnv();

const app = express();
app.use(express.json());

// ---------------------------------------------------------------------------
// 1a) Pantalla mínima pidiendo el mail antes de ir a Mercado Pago
// ---------------------------------------------------------------------------
app.get('/suscribirse', (req, res) => {
  const error = req.query.error === '1';
  res.set('Content-Type', 'text/html; charset=utf-8').send(`<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Club de Investigadores — Suscribirme</title>
<style>
  body { background:#141110; color:#f4e8cf; font-family: -apple-system, Helvetica, Arial, sans-serif;
    min-height:100vh; margin:0; display:flex; align-items:center; justify-content:center; padding:24px; }
  .box { max-width:420px; width:100%; background:#1c1815; border:1px solid #3a352f; border-radius:14px; padding:36px 30px; }
  h1 { color:#ffd477; font-size:19px; margin:0 0 8px; }
  p { color:#8c8478; font-size:13px; line-height:1.5; margin:0 0 22px; }
  input { width:100%; box-sizing:border-box; background:#141110; border:1px solid #3a352f; border-radius:8px;
    padding:13px 16px; color:#f4e8cf; font-size:14px; margin-bottom:14px; }
  button { width:100%; background:#9e2226; color:#f4e8cf; font-weight:800; font-size:13.5px; letter-spacing:0.5px;
    padding:14px; border:none; border-radius:8px; cursor:pointer; }
  .error { color:#e88; font-size:12.5px; margin:-8px 0 14px; }
</style>
</head>
<body>
  <div class="box">
    <h1>Club de Investigadores</h1>
    <p>Ingresá tu mail para continuar con la suscripción de $${SUBSCRIPTION_PRICE}/mes en Mercado Pago.</p>
    ${error ? '<p class="error">No pudimos procesar ese mail. Revisalo e intentá de nuevo.</p>' : ''}
    <form action="/suscribirse/iniciar" method="GET">
      <input type="email" name="email" placeholder="tu@email.com" required>
      <button type="submit">CONTINUAR A MERCADO PAGO</button>
    </form>
  </div>
</body>
</html>`);
});

// ---------------------------------------------------------------------------
// 1b) Crear la suscripción y mandar al cliente al checkout de Mercado Pago
// ---------------------------------------------------------------------------
app.get('/suscribirse/iniciar', async (req, res) => {
  const email = (req.query.email || '').trim();
  if (!email || !email.includes('@')) {
    return res.redirect('/suscribirse?error=1');
  }

  try {
    const body = {
      reason: SUBSCRIPTION_NAME,
      auto_recurring: {
        frequency: 1,
        frequency_type: 'months',
        transaction_amount: Number(SUBSCRIPTION_PRICE),
        currency_id: 'ARS',
      },
      back_url: BACK_URL_SUCCESS,
      notification_url: `${PUBLIC_URL}/webhook/mercadopago`,
      external_reference: `club-${Date.now()}`,
      payer_email: email,
      status: 'pending',
    };

    const mpRes = await fetch('https://api.mercadopago.com/preapproval', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${MP_ACCESS_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });

    const data = await mpRes.json();

    if (!mpRes.ok || !data.init_point) {
      console.error('Error creando preapproval en Mercado Pago:', mpRes.status, data);
      return res
        .status(500)
        .send('No pudimos iniciar la suscripción en este momento. Probá de nuevo en unos minutos.');
    }

    res.redirect(302, data.init_point);
  } catch (err) {
    console.error('Error inesperado en /suscribirse/iniciar:', err);
    res.status(500).send('Error inesperado. Probá de nuevo en unos minutos.');
  }
});

// ---------------------------------------------------------------------------
// 1c) Página de agradecimiento — muestra el código de descuento del 30%
// ---------------------------------------------------------------------------
app.get('/gracias', (req, res) => {
  res.set('Content-Type', 'text/html; charset=utf-8').send(`<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>¡Bienvenido al Club! — Caso Cero</title>
<style>
  body { background:#141110; color:#f4e8cf; font-family: -apple-system, Helvetica, Arial, sans-serif;
    min-height:100vh; margin:0; display:flex; align-items:center; justify-content:center; padding:24px; }
  .box { max-width:460px; width:100%; background:#1c1815; border:1px solid #3a352f; border-radius:14px; padding:40px 34px; text-align:center; }
  .check { width:56px; height:56px; border-radius:50%; background:#4a7c59; display:flex; align-items:center;
    justify-content:center; margin:0 auto 20px; font-size:26px; }
  h1 { color:#ffd477; font-size:21px; margin:0 0 10px; }
  p { color:#8c8478; font-size:13.5px; line-height:1.6; margin:0 0 24px; }
  .code-box { background:#141110; border:1.5px dashed #e1aa49; border-radius:10px; padding:18px; margin-bottom:24px; }
  .code-label { color:#8c8478; font-size:11px; letter-spacing:1px; text-transform:uppercase; margin-bottom:8px; }
  .code { color:#ffd477; font-size:26px; font-weight:800; letter-spacing:3px; }
  a.btn { display:inline-block; background:#9e2226; color:#f4e8cf; font-weight:800; font-size:13px;
    letter-spacing:0.5px; padding:14px 28px; border-radius:8px; text-decoration:none; }
</style>
</head>
<body>
  <div class="box">
    <div class="check">✓</div>
    <h1>¡Ya sos parte del Club!</h1>
    <p>Te vamos a avisar por mail apenas salga un caso nuevo. Mientras tanto, usá este código para tu próxima compra:</p>
    <div class="code-box">
      <div class="code-label">30% off en cualquier caso</div>
      <div class="code">${escapeHtml(DISCOUNT_CODE)}</div>
    </div>
    <a class="btn" href="${SHOPIFY_STORE_URL}">VOLVER A LA TIENDA</a>
  </div>
</body>
</html>`);
});

// ---------------------------------------------------------------------------
// 2) Webhook de Mercado Pago — solo lo registramos en los logs por ahora
// ---------------------------------------------------------------------------
app.post('/webhook/mercadopago', async (req, res) => {
  res.sendStatus(200);
  try {
    console.log('Webhook de Mercado Pago recibido:', JSON.stringify(req.body));
  } catch (err) {
    console.error('Error registrando webhook:', err);
  }
});

// ---------------------------------------------------------------------------
// 3) Panel de suscriptores — protegido con usuario/contraseña (HTTP Basic Auth)
// ---------------------------------------------------------------------------
function requireAdminAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const [scheme, encoded] = header.split(' ');

  if (scheme === 'Basic' && encoded) {
    const [, password] = Buffer.from(encoded, 'base64').toString().split(':');
    if (password === ADMIN_PASSWORD) return next();
  }

  res.set('WWW-Authenticate', 'Basic realm="Club de Investigadores"');
  return res.status(401).send('Acceso restringido.');
}

app.get('/admin/suscriptores', requireAdminAuth, async (req, res) => {
  try {
    const mpRes = await fetch(
      'https://api.mercadopago.com/preapproval/search?sort=date_created&criteria=desc&limit=100',
      { headers: { Authorization: `Bearer ${MP_ACCESS_TOKEN}` } }
    );
    const data = await mpRes.json();
    const suscripciones = data.results || [];

    const ESTADO_LABEL = {
      authorized: 'Activo',
      paused: 'Pausado',
      cancelled: 'Cancelado',
      pending: 'Pendiente',
    };

    const filas = suscripciones
      .map((s) => {
        const estado = ESTADO_LABEL[s.status] || s.status;
        const fecha = s.date_created ? new Date(s.date_created).toLocaleDateString('es-AR') : '—';
        const monto = s.auto_recurring?.transaction_amount
          ? `$${s.auto_recurring.transaction_amount}`
          : '—';
        return `<tr>
          <td>${escapeHtml(s.payer_email || '—')}</td>
          <td><span class="badge badge-${s.status}">${escapeHtml(estado)}</span></td>
          <td>${escapeHtml(monto)}</td>
          <td>${escapeHtml(fecha)}</td>
        </tr>`;
      })
      .join('');

    res.set('Content-Type', 'text/html; charset=utf-8').send(`<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<title>Club de Investigadores — Suscriptores</title>
<style>
  body { background:#141110; color:#f4e8cf; font-family: -apple-system, Helvetica, Arial, sans-serif; padding: 40px; }
  h1 { color:#ffd477; font-size: 22px; }
  .count { color:#8c8478; font-size: 13px; margin-bottom: 24px; }
  table { width:100%; border-collapse: collapse; }
  th, td { text-align:left; padding: 10px 14px; border-bottom: 1px solid #2a2622; font-size: 13.5px; }
  th { color:#8c8478; font-weight:600; text-transform: uppercase; font-size: 11px; letter-spacing: 0.5px; }
  .badge { padding: 3px 10px; border-radius: 999px; font-size: 11.5px; font-weight:700; }
  .badge-authorized { background: rgba(74,124,89,0.2); color:#8fd19e; }
  .badge-paused { background: rgba(225,170,73,0.15); color:#e1aa49; }
  .badge-cancelled { background: rgba(158,34,38,0.2); color:#e88; }
  .badge-pending { background: rgba(140,132,120,0.2); color:#8c8478; }
</style>
</head>
<body>
  <h1>Club de Investigadores — Suscriptores</h1>
  <p class="count">${suscripciones.length} suscripciones encontradas (últimas 100) · <a href="/admin/avisar-caso-nuevo" style="color:#e1aa49;">Avisar caso nuevo por mail →</a></p>
  <table>
    <thead><tr><th>Email</th><th>Estado</th><th>Monto</th><th>Fecha alta</th></tr></thead>
    <tbody>${filas || '<tr><td colspan="4">Todavía no hay suscriptores.</td></tr>'}</tbody>
  </table>
</body>
</html>`);
  } catch (err) {
    console.error('Error consultando suscriptores:', err);
    res.status(500).send('No se pudo cargar la lista de suscriptores.');
  }
});

// ---------------------------------------------------------------------------
// 4) Avisar caso nuevo — formulario + envío de mail a todos los activos
// ---------------------------------------------------------------------------
app.get('/admin/avisar-caso-nuevo', requireAdminAuth, (req, res) => {
  const sent = req.query.sent;
  res.set('Content-Type', 'text/html; charset=utf-8').send(`<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Avisar caso nuevo — Club de Investigadores</title>
<style>
  body { background:#141110; color:#f4e8cf; font-family: -apple-system, Helvetica, Arial, sans-serif; padding:40px; max-width:560px; margin:0 auto; }
  h1 { color:#ffd477; font-size:20px; }
  a { color:#e1aa49; }
  label { display:block; color:#8c8478; font-size:12px; margin:18px 0 6px; text-transform:uppercase; letter-spacing:0.5px; }
  input, textarea { width:100%; box-sizing:border-box; background:#1c1815; border:1px solid #3a352f; border-radius:8px;
    padding:12px 14px; color:#f4e8cf; font-size:14px; font-family:inherit; }
  textarea { min-height:120px; resize:vertical; }
  button { margin-top:22px; background:#9e2226; color:#f4e8cf; font-weight:800; font-size:13.5px;
    letter-spacing:0.5px; padding:14px 26px; border:none; border-radius:8px; cursor:pointer; }
  .ok { background:rgba(74,124,89,0.15); color:#8fd19e; padding:12px 16px; border-radius:8px; margin-top:18px; font-size:13.5px; }
</style>
</head>
<body>
  <p><a href="/admin/suscriptores">← Volver a suscriptores</a></p>
  <h1>Avisar caso nuevo</h1>
  ${sent ? `<div class="ok">Mail enviado a ${escapeHtml(sent)} suscriptores activos.</div>` : ''}
  <form method="POST" action="/admin/avisar-caso-nuevo">
    <label>Nombre del caso nuevo</label>
    <input type="text" name="nombreCaso" placeholder="Ej: El Faro Silencioso" required>
    <label>Mensaje breve (opcional)</label>
    <textarea name="mensaje" placeholder="Un par de líneas contando de qué se trata..."></textarea>
    <button type="submit">ENVIAR A TODOS LOS ACTIVOS</button>
  </form>
</body>
</html>`);
});

app.post('/admin/avisar-caso-nuevo', requireAdminAuth, express.urlencoded({ extended: true }), async (req, res) => {
  try {
    const nombreCaso = (req.body.nombreCaso || '').trim();
    const mensaje = (req.body.mensaje || '').trim();

    if (!nombreCaso) {
      return res.status(400).send('Falta el nombre del caso.');
    }
    if (!RESEND_API_KEY) {
      return res.status(500).send('Falta configurar RESEND_API_KEY en Render — ver la guía de instalación.');
    }

    const mpRes = await fetch(
      'https://api.mercadopago.com/preapproval/search?status=authorized&limit=100',
      { headers: { Authorization: `Bearer ${MP_ACCESS_TOKEN}` } }
    );
    const data = await mpRes.json();
    const emails = (data.results || []).map((s) => s.payer_email).filter(Boolean);

    const subject = `Nuevo caso: ${nombreCaso}`;
    const html = `<div style="background:#141110;padding:40px 24px;font-family:Helvetica,Arial,sans-serif;">
      <div style="max-width:480px;margin:0 auto;background:#1c1815;border:1px solid #3a352f;border-radius:14px;padding:34px;">
        <p style="color:#e1aa49;font-size:11px;letter-spacing:2px;text-transform:uppercase;margin:0 0 10px;">Club de Investigadores</p>
        <h1 style="color:#ffd477;font-size:20px;margin:0 0 14px;">Salió: ${escapeHtml(nombreCaso)}</h1>
        <p style="color:#f4e8cf;opacity:0.85;font-size:14px;line-height:1.6;">${escapeHtml(mensaje) || 'Ya está disponible en tu cuenta.'}</p>
        <p style="color:#8c8478;font-size:12px;margin-top:24px;">Recordá que tenés 30% off en cualquier caso con el código <b style="color:#ffd477;">${escapeHtml(DISCOUNT_CODE)}</b>.</p>
        <a href="${SHOPIFY_STORE_URL}" style="display:inline-block;margin-top:18px;background:#9e2226;color:#f4e8cf;font-weight:800;font-size:12.5px;padding:12px 22px;border-radius:8px;text-decoration:none;">VER EN LA TIENDA</a>
      </div>
    </div>`;

    let enviados = 0;
    for (const to of emails) {
      try {
        const r = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${RESEND_API_KEY}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ from: RESEND_FROM_EMAIL, to, subject, html }),
        });
        if (r.ok) enviados++;
        else console.error('Error enviando a', to, await r.text());
      } catch (err) {
        console.error('Error enviando a', to, err);
      }
    }

    res.redirect(`/admin/avisar-caso-nuevo?sent=${enviados}`);
  } catch (err) {
    console.error('Error en /admin/avisar-caso-nuevo:', err);
    res.status(500).send('No se pudo enviar el aviso. Revisá los logs.');
  }
});

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[c]));
}

// ---------------------------------------------------------------------------
app.get('/', (req, res) => {
  res.send('Caso Cero — Club de Investigadores: servidor activo.');
});

app.listen(PORT, () => {
  console.log(`Servidor escuchando en el puerto ${PORT}`);
});
