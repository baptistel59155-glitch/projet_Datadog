// 1. Initialisation de l'APM Datadog (OBLIGATOIREMENT EN PREMIER)
const tracer = require('dd-trace').init({
  logInjection: true, // Injecte automatiquement les IDs de trace dans les logs
  plugins: true // S'assure que tous les plugins d'intégration automatique (dont fetch/http) sont actifs
});

const express = require('express');
const StatsD = require('hot-shots');
const winston = require('winston'); // <-- Importation de Winston important pour correler traces & logs
const fs = require('fs');
const path = require('path');

// 2.1 Configuration du client DogStatsD pour les métriques
const dogstatsd = new StatsD({
  host: process.env.DD_AGENT_HOST || 'localhost',
  port: 8125,
  prefix: 'myapp.'
});

// 2.2 Configuration du Logger Winston
const logger = winston.createLogger({
  // level: 'debug', pour Afficher les logs du plus bas (debug) au plus haut niveau
  level: 'info',
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.errors({ stack: true }), // Indispensable pour capturer la stack trace
    winston.format.json() // Format final pour Datadog
  ),
  transports: [
    new winston.transports.Console()
  ]
});

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());

// Configuration centralisée des routes Maison : +0.2 / -0.2 °C toutes les 5 secondes (5000 ms)
const MAISON_CONFIG = {
  defaultTemp: Number(process.env.MAISON_DEFAULT_TEMP ?? 19),
  step: Number(process.env.MAISON_STEP ?? 0.2),
  intervalMs: Number(process.env.MAISON_INTERVAL_MS ?? 5000),
  storagePath: process.env.MAISON_STORAGE_PATH || path.join(__dirname, 'data', 'maisons.json')
};

function loadMaisonsState() {
  try {
    if (fs.existsSync(MAISON_CONFIG.storagePath)) {
      const raw = fs.readFileSync(MAISON_CONFIG.storagePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        return parsed;
      }
    }
  } catch (err) {
    logger.error('Erreur lors du chargement de la persistance Maison', {
      error: { message: err.message, kind: err.name, stack: err.stack }
    });
  }
  return {};
}

function saveMaisonsState(state) {
  try {
    fs.mkdirSync(path.dirname(MAISON_CONFIG.storagePath), { recursive: true });
    fs.writeFileSync(MAISON_CONFIG.storagePath, JSON.stringify(state, null, 2), 'utf8');
  } catch (err) {
    logger.error('Erreur lors de la sauvegarde de la persistance Maison', {
      error: { message: err.message, kind: err.name, stack: err.stack }
    });
  }
}

const maisonsState = loadMaisonsState();

function getOrCreateMaison(maisonId) {
  const key = String(maisonId);
  if (!maisonsState[key]) {
    maisonsState[key] = {
      id: key,
      currentTemp: MAISON_CONFIG.defaultTemp,
      targetTemp: MAISON_CONFIG.defaultTemp,
      updatedAt: new Date().toISOString()
    };
    saveMaisonsState(maisonsState);
  }
  return maisonsState[key];
}

// 4. Middleware global : utilise Winston à la place de console.log
app.use((req, res, next) => {
  res.on('finish', () => {
    const statusType = res.statusCode >= 400 ? 'warn' : 'info';
    logger.log(statusType, `Requête ${req.method} ${req.originalUrl}`, {
      message: `Requête ${req.method} ${req.originalUrl}`,
      http_status: res.statusCode,
      http: {
        status_code: res.statusCode
      },
      route: req.path,
      timestamp: new Date().toISOString()
    });
  });
  next();
});

app.get('/back_appel', async (req, res) => {
  if (process.env.DD_SERVICE === 'my-node-back-2') {
    await new Promise(resolve => setTimeout(resolve, 2000));
  }

  logger.info('Traitement de la requête reçue sur le serveur back', {
    route: req.path,
    method: req.method,
    service: process.env.DD_SERVICE
  });
  res.send(` ${process.env.DD_SERVICE} - Réponse du serveur back reçue avec succès !`);
});

// 5. Route de test d'erreur (pour visualiser les exceptions dans l'APM Datadog)
app.get('/error', (req, res) => {
  throw new Error("C'est une erreur de test volontaire pour Datadog APM !");
});

// Routes Maison : 1. Récupérer la température actuelle d'une maison
app.get('/Maison/temperature', (req, res) => {
  const maisonId = req.query.id || 'default';
  const maison = getOrCreateMaison(maisonId);

  logger.info('Consultation température Maison', {
    route: req.path,
    maisonId: maison.id,
    currentTemp: maison.currentTemp,
    targetTemp: maison.targetTemp
  });

  dogstatsd.gauge('maison.temperature.current', maison.currentTemp, [
    `maison:${maison.id}`,
    `service:${process.env.DD_SERVICE || 'back-app'}`
  ]);

  res.json({
    maisonId: maison.id,
    currentTemp: maison.currentTemp,
    targetTemp: maison.targetTemp,
    step: MAISON_CONFIG.step,
    intervalMs: MAISON_CONFIG.intervalMs
  });
});

// Routes Maison : 2. Mettre à jour la température cible
app.post('/Maison/temperature/cible', (req, res) => {
  const { id, targetTemp } = req.body || {};
  const maisonId = id || req.query.id || 'default';

  if (typeof targetTemp !== 'number' || Number.isNaN(targetTemp)) {
    logger.warn('Cible de température invalide pour Maison', {
      route: req.path,
      maisonId,
      targetTemp
    });
    return res.status(400).json({ error: 'targetTemp doit être un nombre valide' });
  }

  const maison = getOrCreateMaison(maisonId);
  maison.targetTemp = Number(targetTemp.toFixed(2));
  maison.updatedAt = new Date().toISOString();
  saveMaisonsState(maisonsState);

  logger.info('Nouvelle température cible enregistrée pour Maison', {
    route: req.path,
    maisonId: maison.id,
    currentTemp: maison.currentTemp,
    targetTemp: maison.targetTemp,
    step: MAISON_CONFIG.step,
    intervalMs: MAISON_CONFIG.intervalMs
  });

  dogstatsd.gauge('maison.temperature.target', maison.targetTemp, [
    `maison:${maison.id}`,
    `service:${process.env.DD_SERVICE || 'back-app'}`
  ]);
  dogstatsd.increment('maison.temperature.target_updates', 1, [
    `maison:${maison.id}`
  ]);

  res.json({
    ok: true,
    maisonId: maison.id,
    currentTemp: maison.currentTemp,
    targetTemp: maison.targetTemp,
    step: MAISON_CONFIG.step,
    intervalMs: MAISON_CONFIG.intervalMs
  });
});

// Progression périodique par paliers de 0.2 °C toutes les 5 secondes vers la température cible
setInterval(() => {
  const absStep = Math.abs(MAISON_CONFIG.step);
  if (absStep === 0) return;

  for (const maison of Object.values(maisonsState)) {
    const diff = maison.targetTemp - maison.currentTemp;
    if (Math.abs(diff) < 1e-9) continue;

    const nextTemp =
      Math.abs(diff) <= absStep
        ? maison.targetTemp
        : maison.currentTemp + Math.sign(diff) * absStep;

    maison.currentTemp = Number(nextTemp.toFixed(2));
    maison.updatedAt = new Date().toISOString();
    saveMaisonsState(maisonsState);

    const tags = [
      `maison:${maison.id}`,
      `service:${process.env.DD_SERVICE || 'back-app'}`
    ];

    dogstatsd.gauge('maison.temperature.current', maison.currentTemp, tags);
    dogstatsd.increment('maison.temperature.steps', 1, tags);

    logger.info('Évolution progressive de la température Maison', {
      maisonId: maison.id,
      currentTemp: maison.currentTemp,
      targetTemp: maison.targetTemp,
      step: absStep,
      intervalMs: MAISON_CONFIG.intervalMs
    });
  }
}, MAISON_CONFIG.intervalMs);

// 6. Gestionnaire 404 (À placer TOUT À LA FIN, après toutes les routes valides)
app.use((req, res, next) => {
  res.status(404).send(`
    <!DOCTYPE html>
    <html lang="fr">
      <head>
        <meta charset="UTF-8">
        <title>Erreur 404 - Page non trouvée</title>
      </head>
      <body>
        <h1>404 - Introuvable</h1>
        <p>La ressource <code>${req.originalUrl}</code> demandée n'existe pas.</p>
      </body>
    </html>
  `);
});

// 7. Démarrage du serveur
app.listen(PORT, () => {
  logger.info(`Serveur démarré avec succès sur le port ${PORT}`, {
    port: PORT,
    service: process.env.DD_SERVICE,
    step: MAISON_CONFIG.step,
    intervalMs: MAISON_CONFIG.intervalMs
  });
});
