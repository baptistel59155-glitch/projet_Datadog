// 1. Initialisation de l'APM Datadog (OBLIGATOIREMENT EN PREMIER)
const tracer = require('dd-trace').init({
  logInjection: true,
  plugins: true
});

const express = require('express');
const StatsD = require('hot-shots');
const winston = require('winston');

// 2.1 Configuration du client DogStatsD pour les métriques
const dogstatsd = new StatsD({
  host: process.env.DD_AGENT_HOST || 'localhost',
  port: 8125
});

// 2.2 Configuration du Logger Winston
const logger = winston.createLogger({
  level: 'info',
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.errors({ stack: true }),
    winston.format.json()
  ),
  transports: [
    new winston.transports.Console()
  ]
});

const app = express();
const PORT = process.env.PORT || 3000;

// Intervalle de rechargement automatique de la page dans le navigateur (en secondes)
const RELOAD_SECONDS = 60;

// Diminution progressive de température quand le chauffage est éteint ou en panne
const MIN_OFF_TEMP = 15.0;
const COOLING_STEP = 0.2;

// URLs du backend sur 10.31.28.210:4001
const BACKEND_TEMP_URL = 'http://10.31.28.210:4001/Maison/temperature';
const BACKEND_TARGET_URL = 'http://10.31.28.210:4001/Maison/temperature/cible';

// Correspondance : id de la maison affichée -> id de la maison côté backend
const BACKEND_HOUSE_MAPPING = {
  1: '1',
  2: '2',
  3: '3'
};

const VALID_STATUSES = ['allume', 'eteint', 'en_panne'];

function normalizeStatus(value) {
  return VALID_STATUSES.includes(value) ? value : 'eteint';
}

function getStatusDisplay(status) {
  if (status === 'en_panne' || status === 'coupure_courant') {
    return { label: status === 'coupure_courant' ? 'Coupure électrique' : 'En panne', color: '#fd7e14' };
  }
  if (status === 'allume') {
    return { label: 'Allumé', color: '#28a745' };
  }
  if (status === 'surconsommation') {
    return { label: 'Surconsommation', color: '#ffc107' };
  }
  return { label: 'Éteint', color: '#dc3545' };
}

app.use(express.json());

// 3. Middleware global : logs structurés avec Winston
app.use((req, res, next) => {
  res.on('finish', () => {
    const statusType = res.statusCode >= 400 ? 'error' : 'info';

    logger.log(statusType, `Requête ${req.method} ${req.originalUrl}`, {
      http_status: res.statusCode,
      http: { status_code: res.statusCode },
      route: req.path,
      timestamp: new Date().toISOString(),
      ...res.locals
    });
  });
  next();
});

// Liste des 3 conteneurs backend
const backends = [
  'http://my-back-container-1:3000',
  'http://my-back-container-2:3000',
  'http://my-back-container-3:3000'
];

// Route principale '/'
app.get('/', (req, res) => {
  dogstatsd.increment('page.views', 1, ['env:production', 'route:home']);

  res.send(`
    <!DOCTYPE html>
    <html lang="fr">
      <head>
        <meta charset="UTF-8">
        <title>Mon Application Web Observabilisée</title>
        <script src="https://www.datadoghq-browser-agent.com/eu1/v5/datadog-rum.js"></script>
        <script>
          window.DD_RUM && window.DD_RUM.init({
            applicationId: '19f15b29-129c-4e30-abf1-2b142e8ef550',
            clientToken: 'pubdfaf7780b9c87c02322d847929c10554',
            site: 'datadoghq.eu',
            service: 'my-node-app',
            env: 'production',
            version: '1.0.0',
            sessionSampleRate: 100,
            sessionReplaySampleRate: 20,
            trackResources: true,
            trackUserInteractions: true,
            trackLongTasks: true,
          });
        </script>
      </head>
      <body>
        <h1>Hello World !</h1>
        <p>L'application Node.js est pleinement connectée à Datadog.</p>
        <p>Rechargement automatique du navigateur toutes les <span id="reload-seconds"></span> secondes.</p>

        <script>
          const RELOAD_SECONDS = ${RELOAD_SECONDS};
          document.getElementById('reload-seconds').textContent = RELOAD_SECONDS;
          setInterval(() => {
            window.location.reload();
          }, RELOAD_SECONDS * 1000);
        </script>
      </body>
    </html>
  `);
});

app.get('/appel_back', async (req, res) => {
  let targetBackend = '';

  try {
    const randomIndex = Math.floor(Math.random() * backends.length);
    targetBackend = backends[randomIndex];

    logger.info(`[Front] Appel envoyé vers : ${targetBackend}`, { targetBackend });

    const response = await fetch(`${targetBackend}/back_appel`);

    if (!response.ok) {
      throw new Error(`Erreur HTTP : ${response.status}`);
    }

    const data = await response.text();
    res.send(`Appel du serveur ${targetBackend} - ${data}`);

  } catch (error) {
    logger.error(`[Front] Erreur lors de l'appel vers ${targetBackend} : ${error.message}`, {
      error: {
        message: error.message,
        kind: error.name,
        stack: error.stack
      },
      target_backend: targetBackend
    });

    res.status(500).send(`Erreur lors de l'appel au back : ${targetBackend} - ${error.message}`);
  }
});

app.get('/temperature', async (req, res) => {
  const serviceName = process.env.DD_SERVICE || 'my-node-app-1';
  const match = serviceName.match(/\d+$/);
  const containerId = match ? parseInt(match[0], 10) : 1;

  const startHouse = (containerId - 1) * 10 + 1;
  const endHouse = containerId * 10;

  const summary = [];

  for (let i = startHouse; i <= endHouse; i++) {
    const temperature = parseFloat((Math.random() * (25 - 15) + 15).toFixed(2));
    const nomMaison = `${i}-${containerId}`;

    logger.info(`Température mesurée pour Maison ${nomMaison} : ${temperature} °C`, {
      temperature,
      Maison: nomMaison,
      container: serviceName
    });

    const tags = ['env:production', `Maison:${nomMaison}`, `container:${serviceName}`];
    dogstatsd.gauge('app.temperature', temperature, tags, (error) => {
      if (error) {
        logger.error(`Erreur DogStatsD pour Maison ${nomMaison} : ${error.message}`, { error });
      }
    });

    summary.push(`Maison ${nomMaison} : ${temperature} °C`);
  }

  res.send(`[${serviceName}] Tranche mesurée avec succès :\n\n` + summary.join('\n'));
});

// Relais routes Maison vers les conteneurs backend
app.get('/Maison/temperature', async (req, res) => {
  const id = req.query.id || 'default';
  const targetBackend = backends[Math.floor(Math.random() * backends.length)];

  try {
    const response = await fetch(`${targetBackend}/Maison/temperature?id=${encodeURIComponent(id)}`);
    const data = await response.json();
    logger.info('[Front] Consultation /Maison/temperature relayée', { targetBackend, maisonId: id });
    res.status(response.status).json(data);
  } catch (error) {
    logger.error('[Front] Erreur relais /Maison/temperature', {
      targetBackend,
      error: { message: error.message, kind: error.name, stack: error.stack }
    });
    res.status(502).json({ error: error.message });
  }
});

app.post('/Maison/temperature/cible', async (req, res) => {
  const targetBackend = backends[Math.floor(Math.random() * backends.length)];

  try {
    const response = await fetch(`${targetBackend}/Maison/temperature/cible`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req.body || {})
    });
    const data = await response.json();
    logger.info('[Front] Mise à jour cible /Maison/temperature/cible relayée', { targetBackend, body: req.body });
    res.status(response.status).json(data);
  } catch (error) {
    logger.error('[Front] Erreur relais /Maison/temperature/cible', {
      targetBackend,
      error: { message: error.message, kind: error.name, stack: error.stack }
    });
    res.status(502).json({ error: error.message });
  }
});

// --- Liste des maisons avec statut unique (allume | eteint | en_panne) ---
const houses = [
  { id: 1, name: 'Maison 1', currentTemp: 19.5, targetTemp: 20.0, statut: 'allume' },
  { id: 2, name: 'Maison 2', currentTemp: 18.0, targetTemp: 19.0, statut: 'allume' },
  { id: 3, name: 'Maison 3', currentTemp: 21.2, targetTemp: 21.0, statut: 'eteint' },
  { id: 4, name: 'Maison 4', currentTemp: 17.5, targetTemp: 18.5, statut: 'allume' },
  { id: 5, name: 'Maison 5', currentTemp: 20.0, targetTemp: 20.0, statut: 'allume' }
];

async function fetchBackendTemp(backendHouseId) {
  const response = await fetch(
    `${BACKEND_TEMP_URL}?id=${encodeURIComponent(backendHouseId)}`,
    { signal: AbortSignal.timeout(3000) }
  );

  if (!response.ok) {
    throw new Error(`Erreur HTTP ${response.status} pour id=${backendHouseId}`);
  }

  const data = await response.json();
  const rawTemp = data.currentTemp ?? data.temperature ?? data.temp;
  const parsedTemp = Number(rawTemp);

  if (Number.isNaN(parsedTemp)) {
    throw new Error(`Température invalide reçue pour id=${backendHouseId}`);
  }

  return parsedTemp;
}

async function syncDisplayedHousesTemps(displayedHouses) {
  await Promise.all(
    displayedHouses.map(async (house) => {
      if (house.statut !== 'allume') return;

      const sourceId = BACKEND_HOUSE_MAPPING[house.id];
      if (!sourceId) return;

      try {
        house.currentTemp = await fetchBackendTemp(sourceId);
        logger.info('Température actuelle synchronisée', {
          houseId: house.id,
          houseName: house.name,
          backendHouseId: sourceId,
          currentTemp: house.currentTemp,
          targetTemp: house.targetTemp,
          statut: house.statut
        });
      } catch (error) {
        logger.error('Échec synchronisation température maison', {
          houseId: house.id,
          backendHouseId: sourceId,
          error: error.message
        });
      }
    })
  );
}

function updateOffHousesTemp(displayedHouses) {
  displayedHouses.forEach((house) => {
    if (house.statut !== 'allume' && house.currentTemp > MIN_OFF_TEMP) {
      const nextTemp = Math.max(
        MIN_OFF_TEMP,
        Number((house.currentTemp - COOLING_STEP).toFixed(1))
      );
      house.currentTemp = nextTemp;

      logger.info('Diminution progressive température (chauffage éteint ou en panne)', {
        houseId: house.id,
        houseName: house.name,
        currentTemp: house.currentTemp,
        targetTemp: house.targetTemp,
        statut: house.statut
      });
    }
  });
}

// --- Route GET /thermostat (3 maisons : 1 -> 1, 2 -> 2, 3 -> 3) ---
app.get('/thermostat', async (req, res) => {
  const displayedHouses = houses.slice(0, 3);
  await syncDisplayedHousesTemps(displayedHouses);
  updateOffHousesTemp(displayedHouses);

  logger.info('Requête GET /thermostat', {
    route: '/thermostat',
    housesCount: displayedHouses.length,
    houses: displayedHouses.map(h => ({
      id: h.id,
      name: h.name,
      currentTemp: h.currentTemp,
      targetTemp: h.targetTemp,
      statut: h.statut
    }))
  });

  const housesHtml = displayedHouses.map(h => {
    const display = getStatusDisplay(h.statut);

    return `
      <div style="border: 1px solid #ddd; padding: 15px; margin-bottom: 10px; border-radius: 5px; max-width: 520px;">
        <h3>${h.name}</h3>
        <p>Statut : <strong id="status-${h.id}" style="color: ${display.color};">${display.label}</strong></p>
        <p>Température actuelle : <strong>${h.currentTemp} °C</strong></p>
        <p>Température souhaitée : <span id="target-${h.id}">${h.targetTemp}</span> °C</p>
        <div style="margin-top: 10px;">
          <button onclick="adjustTemp(${h.id}, -0.5)">-</button>
          <button onclick="adjustTemp(${h.id}, 0.5)">+</button>
          <select id="status-select-${h.id}" onchange="changeStatus(${h.id}, this.value)" style="margin-left: 10px; padding: 5px 8px; border-radius: 3px; border: 1px solid #ccc;">
            <option value="allume" ${h.statut === 'allume' ? 'selected' : ''}>Allumé</option>
            <option value="eteint" ${h.statut === 'eteint' ? 'selected' : ''}>Éteint</option>
            <option value="en_panne" ${h.statut === 'en_panne' ? 'selected' : ''}>En panne</option>
          </select>
          <button onclick="validateTemp(${h.id})" style="margin-left: 10px; background-color: #28a745; color: white; border: none; padding: 5px 10px; cursor: pointer; border-radius: 3px;">Valider</button>
        </div>
      </div>
    `;
  }).join('');

  res.send(`
    <!DOCTYPE html>
    <html lang="fr">
      <head>
        <meta charset="UTF-8">
        <title>Gestion du Thermostat</title>
        <script>
          const RELOAD_SECONDS = ${RELOAD_SECONDS};
          const housesData = ${JSON.stringify(displayedHouses)};

          function getStatusInfo(statut) {
            if (statut === 'en_panne') {
              return { key: 'en_panne', label: 'En panne', color: '#fd7e14' };
            }
            if (statut === 'allume') {
              return { key: 'allume', label: 'Allumé', color: '#28a745' };
            }
            return { key: 'eteint', label: 'Éteint', color: '#dc3545' };
          }

          function renderHouseState(house) {
            const info = getStatusInfo(house.statut);
            const statusEl = document.getElementById('status-' + house.id);
            const selectEl = document.getElementById('status-select-' + house.id);

            if (statusEl) {
              statusEl.innerText = info.label;
              statusEl.style.color = info.color;
            }
            if (selectEl) {
              selectEl.value = info.key;
            }
          }

          function adjustTemp(id, delta) {
            const house = housesData.find(h => h.id === id);
            if (house) {
              house.targetTemp = parseFloat((house.targetTemp + delta).toFixed(1));
              document.getElementById('target-' + id).innerText = house.targetTemp;
            }
          }

          function changeStatus(id, nextStatus) {
            const house = housesData.find(h => h.id === id);
            if (!house) return;
            house.statut = nextStatus;
            renderHouseState(house);
          }

          function validateTemp(id) {
            const house = housesData.find(h => h.id === id);
            if (house) {
              fetch('/thermostat/update', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  id: house.id,
                  targetTemp: house.targetTemp,
                  statut: house.statut
                })
              })
              .then(r => r.json())
              .then((data) => {
                const info = getStatusInfo(house.statut);
                const syncMsg = data.backendSynced ? ' (envoyé au backend)' : ' (local uniquement)';
                alert('Validation enregistrée pour ' + house.name + ' — Statut : ' + info.label + ' | Température cible : ' + house.targetTemp + ' °C' + syncMsg);
              });
            }
          }

          setInterval(() => {
            window.location.reload();
          }, RELOAD_SECONDS * 1000);
        </script>
      </head>
      <body style="font-family: Arial, sans-serif; margin: 40px;">
        <h1>Gestion du Chauffage - Thermostat</h1>
        <p>Ajustez la température cible et choisissez le statut de chaque maison :</p>
        ${housesHtml}
        <p style="color: #555; font-size: 0.9em;">Rechargement automatique du navigateur toutes les ${RELOAD_SECONDS} secondes.</p>
        <p style="margin-top: 20px;"><a href="/">Retour à l'accueil</a></p>
      </body>
    </html>
  `);
});

// --- Route POST /thermostat/update (validation : local + backend + log statut + métriques) ---
app.post('/thermostat/update', async (req, res) => {
  const { id, targetTemp, statut } = req.body;
  const house = houses.find(h => h.id === Number(id));

  if (!house) {
    logger.error('Modification thermostat : maison introuvable', { id });
    return res.status(404).json({ error: 'Maison non trouvée' });
  }

  const prevStatus = house.statut;

  if (typeof targetTemp === 'number') {
    house.targetTemp = targetTemp;
  }
  if (typeof statut === 'string' && VALID_STATUSES.includes(statut)) {
    house.statut = normalizeStatus(statut);
  }

  const etat = house.statut;

  // Log spécial dès que le statut change (allumé, éteint, en panne)
  if (etat !== prevStatus) {
    const logStatutPayload = {
      route: '/thermostat/update',
      type: 'changement_statut',
      houseId: house.id,
      maison: house.name,
      temperature_actuelle: house.currentTemp,
      temperature_demandee: house.targetTemp,
      statut: etat,
      ancien_statut: prevStatus
    };

    if (etat === 'en_panne') {
      logger.error(
        `Log statut — ${house.name} | Statut : En panne | Température actuelle : ${house.currentTemp} °C | Température demandée : ${house.targetTemp} °C`,
        logStatutPayload
      );
    } else if (etat === 'allume') {
      logger.info(
        `Log statut — ${house.name} | Statut : Allumé | Température actuelle : ${house.currentTemp} °C | Température demandée : ${house.targetTemp} °C`,
        logStatutPayload
      );
    } else if (etat === 'eteint') {
      logger.info(
        `Log statut — ${house.name} | Statut : Éteint | Température actuelle : ${house.currentTemp} °C | Température demandée : ${house.targetTemp} °C`,
        logStatutPayload
      );
    }
  }

  const sourceId = BACKEND_HOUSE_MAPPING[house.id] || String(house.id);
  let backendResponse = null;
  let backendSynced = false;

  try {
    const response = await fetch(BACKEND_TARGET_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: sourceId,
        targetTemp: house.targetTemp,
        statut: house.statut
      }),
      signal: AbortSignal.timeout(3000)
    });

    const contentType = response.headers.get('content-type') || '';
    backendResponse = contentType.includes('application/json')
      ? await response.json()
      : await response.text();

    if (!response.ok) {
      throw new Error(`Erreur HTTP ${response.status} depuis le backend`);
    }

    backendSynced = true;
    logger.info('Température cible envoyée au backend avec succès', {
      route: '/thermostat/update',
      houseId: house.id,
      maison: house.name,
      backendHouseId: sourceId,
      temperature_actuelle: house.currentTemp,
      temperature_demandee: house.targetTemp,
      statut: etat
    });
  } catch (error) {
    logger.error('Échec envoi température cible au backend', {
      route: '/thermostat/update',
      houseId: house.id,
      maison: house.name,
      backendHouseId: sourceId,
      temperature_actuelle: house.currentTemp,
      temperature_demandee: house.targetTemp,
      statut: etat,
      error: error.message
    });
  }

  logger.info('Modification thermostat enregistrée', {
    route: '/thermostat/update',
    houseId: house.id,
    maison: house.name,
    temperature_actuelle: house.currentTemp,
    temperature_demandee: house.targetTemp,
    statut: etat,
    backendSynced
  });

  const tags = [
    'env:production',
    `maison:${house.name}`,
    `statut:${etat}`
  ];
  dogstatsd.gauge('thermostat.target_temp', house.targetTemp, tags);
  dogstatsd.gauge('thermostat.statut', etat === 'allume' ? 1 : 0, tags);

  res.locals.backendSynced = backendSynced;
  res.locals.houseId = house.id;
  res.locals.maison = house.name;
  res.locals.temperature_actuelle = house.currentTemp;
  res.locals.temperature_demandee = house.targetTemp;
  res.locals.statut = etat;

  if (!backendSynced) {
    return res.status(500).json({
      ok: false,
      house,
      backendSynced: false,
      error: 'Échec de synchronisation avec le backend'
    });
  }

  res.json({
    ok: true,
    house,
    backendSynced,
    backendResponse
  });
});

// --- Ajout /conso_energie ---
app.post('/conso_energie/equipement', async (req, res) => {
  const payload = JSON.stringify(req.body || {});
  const results = await Promise.allSettled(
    backends.map(async (url) => {
      const r = await fetch(`${url}/conso_energie/equipement`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload,
        signal: AbortSignal.timeout(3000)
      });
      const json = await r.json();
      if (!r.ok) throw new Error(json.error || `HTTP ${r.status}`);
      return json;
    })
  );
  const ok = results.find((r) => r.status === 'fulfilled');
  if (!ok) return res.status(502).json({ error: 'Aucun backend disponible' });
  const m = ok.value.maison || ok.value.house;
  const maisonId = m?.maisonId || m?.id;
  const watts = Number(m?.activeWattsTotal ?? m?.totalWatts ?? 0);
  if (m && m.metricsSent) {
    dogstatsd.gauge('front.conso_energie.watts', watts, [
      'env:production',
      `maison:${maisonId}`,
      `statut:${m.statut}`
    ]);
  }
  res.json(ok.value);
});

app.post('/conso_energie/statut', async (req, res) => {
  const payload = JSON.stringify(req.body || {});
  const results = await Promise.allSettled(
    backends.map(async (url) => {
      const r = await fetch(`${url}/conso_energie/statut`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload,
        signal: AbortSignal.timeout(3000)
      });
      const json = await r.json();
      if (!r.ok) throw new Error(json.error || `HTTP ${r.status}`);
      return json;
    })
  );
  const ok = results.find((r) => r.status === 'fulfilled');
  if (!ok) return res.status(502).json({ error: 'Aucun backend disponible' });
  const m = ok.value.maison || ok.value.house;
  const maisonId = m?.maisonId || m?.id;
  const watts = Number(m?.activeWattsTotal ?? m?.totalWatts ?? 0);
  if (m && m.metricsSent) {
    dogstatsd.gauge('front.conso_energie.watts', watts, [
      'env:production',
      `maison:${maisonId}`,
      `statut:${m.statut}`
    ]);
  }
  res.json(ok.value);
});

app.get('/conso_energie', async (req, res) => {
  const targetBackend = backends[Math.floor(Math.random() * backends.length)];
  try {
    const r = await fetch(`${targetBackend}/conso_energie`, { signal: AbortSignal.timeout(3000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const data = await r.json();
    const list = Array.isArray(data.houses) ? data.houses : (Array.isArray(data.maisons) ? data.maisons : []);

    list.forEach((m) => {
      const maisonId = m.maisonId || m.id;
      const watts = Number(m.activeWattsTotal ?? m.totalWatts ?? 0);
      if (m.metricsSent) {
        dogstatsd.gauge('front.conso_energie.watts', watts, [
          'env:production',
          `maison:${maisonId}`,
          `statut:${m.statut}`
        ]);
      }
    });

    const cardsHtml = list.map((m) => {
      const maisonId = m.maisonId || m.id;
      const watts = Number(m.activeWattsTotal ?? m.totalWatts ?? 0);
      const display = getStatusDisplay(m.statut);
      const eq = m.equipments || {};
      const keys = ['chauffage', 'television', 'eclairage'];

      const eqHtml = keys.map((k) => {
        const item = eq[k] || { label: k, on: true, watts: 0, nominalWatts: 0 };
        return `
          <li style="margin-bottom: 8px; display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;">
            <span>
              <strong>${item.label}</strong> : <strong>${item.watts} W</strong> (${item.nominalWatts} W nominal)
              — <span>${item.on ? 'Allumé' : 'Éteint'}</span>
            </span>
            <button onclick="toggleEq('${maisonId}', '${k}', ${!item.on})" style="padding: 4px 10px; cursor: pointer; border-radius: 3px; border: 1px solid #ccc; background: #f8f9fa;">
              ${item.on ? 'Éteindre' : 'Allumer'}
            </button>
          </li>
        `;
      }).join('');

      return `
        <div style="border: 1px solid #ddd; padding: 18px; margin-bottom: 14px; border-radius: 5px; max-width: 680px;">
          <h3 style="margin-top: 0;">${m.name}</h3>
          <p>Statut : <strong id="status-${maisonId}" style="color: ${display.color};">${display.label}</strong></p>
          <p>Consommation totale : <strong>${watts} W</strong></p>
          <p>Métriques : <strong>${m.metricsSent ? 'Actives' : 'Stoppées'}</strong></p>
          <ul style="margin: 12px 0; padding-left: 20px;">${eqHtml}</ul>
          <div style="margin-top: 12px;">
            <select id="status-select-${maisonId}" onchange="setStatut('${maisonId}', this.value)" style="padding: 5px 8px; border-radius: 3px; border: 1px solid #ccc;">
              <option value="allume" ${m.statut === 'allume' ? 'selected' : ''}>Allumé</option>
              <option value="eteint" ${m.statut === 'eteint' ? 'selected' : ''}>Éteint</option>
              <option value="surconsommation" ${m.statut === 'surconsommation' ? 'selected' : ''}>Surconsommation</option>
              <option value="coupure_courant" ${m.statut === 'coupure_courant' ? 'selected' : ''}>Coupure électrique</option>
            </select>
          </div>
        </div>
      `;
    }).join('');

    res.send(`
      <!DOCTYPE html>
      <html lang="fr">
        <head>
          <meta charset="UTF-8">
          <title>Consommation Énergie</title>
          <script>
            const RELOAD_SECONDS = ${RELOAD_SECONDS};

            function toggleEq(id, equipment, on) {
              fetch('/conso_energie/equipement', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id, equipment, on })
              }).then(() => window.location.reload());
            }

            function setStatut(id, statut) {
              fetch('/conso_energie/statut', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id, statut })
              }).then(() => window.location.reload());
            }

            setInterval(() => {
              window.location.reload();
            }, RELOAD_SECONDS * 1000);
          </script>
        </head>
        <body style="font-family: Arial, sans-serif; margin: 40px;">
          <h1>Consommation Énergie (4 maisons)</h1>
          <p>Consultez la consommation électrique et l'état des équipements de chaque maison :</p>
          ${cardsHtml}
          <p style="color: #555; font-size: 0.9em;">Rechargement automatique du navigateur toutes les ${RELOAD_SECONDS} secondes.</p>
          <p style="margin-top: 20px;"><a href="/">Retour à l'accueil</a></p>
        </body>
      </html>
    `);
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

// Gestionnaire 404
app.use((req, res) => {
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

// Démarrage du serveur
app.listen(PORT, () => {
  logger.info(`Serveur démarré avec succès sur le port ${PORT}`, {
    port: PORT,
    service: process.env.DD_SERVICE
  });
});
