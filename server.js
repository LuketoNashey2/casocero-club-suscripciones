// Caso Cero — Club de Investigadores
// Servidor que conecta el botón "Suscribirme" con Mercado Pago (Suscripciones).
//
// Qué hace:
//  1. GET /suscribirse   → crea una suscripción en Mercado Pago y redirige al
//     cliente al checkout de MP para que autorice el cobro recurrente.
//  2. POST /webhook/mercadopago → Mercado Pago avisa acá cada vez que la
//     suscripción cambia de estado (autorizada, pausada, cancelada) o cobra
//     una cuota. Por ahora solo lo registramos en los logs (no hace falta
//     más: ver el punto 3).
//  3. GET /admin/suscriptores → un panel simple y protegido con contraseña
//     donde ves la lista completa de suscriptores y su estado, consultada
//     en vivo directo a Mercado Pago (que ya es la fuente de verdad — no
//     hace falta duplicar esa información en ningún otro lado).
//
// No usa base de datos propia ni necesita acceso a la API de Shopify: todo
// el estado de las suscripciones vive en Mercado Pago.

import express from 'express';

const {
  MP_ACCESS_TOKEN,
  PUBLIC_URL,
  SUBSCRIPTION_PRICE = '4990',
  SUBSCRIPTION_NAME = 'Club de Investigadores - Caso Cero',
  BACK_URL_SUCCESS = 'https://caso-cero-2.myshopify.com',
  ADMIN_PASSWORD,
  PORT = 3000,
} = process.env;

function checkEnv() {
  const required = ['MP_ACCESS_TOKEN', 'PUBLIC_URL', 'ADMIN_PASSWORD'];
  const missing = required.filter((k) => !process.env[k]);
  if (missing.length) {
    console.error(`Faltan variables de entorno: ${missing.join(', ')}`);
  }
}
checkEnv();

const app = express();
app.use(express.json());

// ---------------------------------------------------------------------------
// 1) Crear la suscripción y mandar al cliente al checkout de Mercado Pago
// ---------------------------------------------------------------------------
app.get('/suscribirse', async (req, res) => {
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
      console.error('Error creando preapproval en Mercado Pago:', data);
      return res
        .status(500)
        .send('No pudimos iniciar la suscripción en este momento. Probá de nuevo en unos minutos.');
    }

    res.redirect(302, data.init_point);
  } catch (err) {
    console.error('Error inesperado en /suscribirse:', err);
    res.status(500).send('Error inesperado. Probá de nuevo en unos minutos.');
  }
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
  <p class="count">${suscripciones.length} suscripciones encontradas (últimas 100)</p>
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
