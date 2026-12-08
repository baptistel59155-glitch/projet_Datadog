// 1. Initialisation de l'APM Datadog (OBLIGATOIREMENT EN PREMIER)
const tracer = require('dd-trace').init({
  logInjection: true, // Injecte automatiquement les IDs de trace dans les logs
  plugins: true // S'assure que tous les plugins d'intégration automatique (dont fetch/http) sont actifs
});

const express = require('express');
const StatsD = require('hot-shots');
const winston = require('winston'); // <-- Importation de Winston important pour correler traces & logs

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
    winston.format.errors({ stack: true }), // Indispensable pour capturer la stack trace
    winston.format.json() // Format final pour Datadog 
  ), 
  transports: [ 
    new winston.transports.Console() 
  ]
});  

const app = express();
const PORT = process.env.PORT || 3000;

// 3. Middleware global : utilise Winston à la place de console.log
app.use((req, res, next) => { 
  res.on('finish', () => { 
    const statusType = res.statusCode >= 400 ? 'warn' : 'info'; 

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
        <!-- SDK Client Datadog RUM -->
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


app.get('/temperature', async (req, res, next) => {
  const serviceName = process.env.DD_SERVICE || 'my-node-app-1';
  const match = serviceName.match(/\d+$/);
  const containerId = match ? parseInt(match[0], 10) : 1;

  const startHouse = (containerId - 1) * 10 + 1;
  const endHouse = containerId * 10;

  const summary = [];

  for (let i = startHouse; i <= endHouse; i++) {
    const temperature = parseFloat((Math.random() * (25 - 15) + 15).toFixed(2));
    
    // Format demandé : Numéro de maison - Numéro du conteneur (ex: 11-2)
    const nomMaison = `${i}-${containerId}`;

    // IMPORTANT : On l'ajoute dans l'objet Winston pour qu'il devienne une facette Datadog
    logger.info(`Température mesurée pour Maison ${nomMaison} : ${temperature} °C`, { 
      temperature, 
      Maison: nomMaison,
      container: serviceName
    });

    const tags = ['env:production', `Maison:${nomMaison}`, `container:${serviceName}`];
    dogstatsd.gauge('app.temperature', temperature, tags, (error) => {
      if (error) {
        console.error(`Erreur DogStatsD pour Maison ${nomMaison} :`, error);
      }
    });

    summary.push(`Maison ${nomMaison} : ${temperature} °C`);
  }

  res.send(`[${serviceName}] Tranche mesurée avec succès :\n\n` + summary.join('\n'));
});

// --- Liste des maisons avec état Marche/Arrêt ---
const houses = [
  { id: 1, name: 'Maison 1', currentTemp: 19.5, targetTemp: 20.0, isOn: true },
  { id: 2, name: 'Maison 2', currentTemp: 18.0, targetTemp: 19.0, isOn: true },
  { id: 3, name: 'Maison 3', currentTemp: 21.2, targetTemp: 21.0, isOn: false },
  { id: 4, name: 'Maison 4', currentTemp: 17.5, targetTemp: 18.5, isOn: true },
  { id: 5, name: 'Maison 5', currentTemp: 20.0, targetTemp: 20.0, isOn: true }
];

// --- Route GET /thermostat ---
app.get('/thermostat', (req, res) => {
  logger.info('Requête GET /thermostat', {
    route: '/thermostat',
    housesCount: houses.length,
    houses: houses.map(h => ({
      id: h.id,
      name: h.name,
      currentTemp: h.currentTemp,
      targetTemp: h.targetTemp,
      isOn: h.isOn,
      etat: h.isOn ? 'allume' : 'eteint'
    }))
  });

  const housesHtml = houses.map(h => `
    <div style="border: 1px solid #ddd; padding: 15px; margin-bottom: 10px; border-radius: 5px; max-width: 400px;">
      <h3>${h.name}</h3>
      <p>État du chauffage : <strong id="status-${h.id}" style="color: ${h.isOn ? '#28a745' : '#dc3545'};">${h.isOn ? 'Marche (On)' : 'Arrêt (Off)'}</strong></p>
      <p>Température actuelle : <strong>${h.currentTemp} °C</strong></p>
      <p>Température souhaitée : <span id="target-${h.id}">${h.targetTemp}</span> °C</p>
      <button onclick="adjustTemp(${h.id}, -0.5)">-</button>
      <button onclick="adjustTemp(${h.id}, 0.5)">+</button>
      <button id="power-btn-${h.id}" onclick="togglePower(${h.id})" style="margin-left: 10px; background-color: ${h.isOn ? '#dc3545' : '#007bff'}; color: white; border: none; padding: 5px 10px; cursor: pointer; border-radius: 3px;">${h.isOn ? 'Arrêter (Off)' : 'Allumer (On)'}</button>
      <button onclick="validateTemp(${h.id})" style="margin-left: 10px; background-color: #28a745; color: white; border: none; padding: 5px 10px; cursor: pointer; border-radius: 3px;">Valider</button>
    </div>
  `).join('');

  res.send(`
    <!DOCTYPE html>
    <html lang="fr">
      <head>
        <meta charset="UTF-8">
        <title>Gestion du Thermostat</title>
        <script>
          const housesData = ${JSON.stringify(houses)};

          function adjustTemp(id, delta) {
            const house = housesData.find(h => h.id === id);
            if (house) {
              house.targetTemp = parseFloat((house.targetTemp + delta).toFixed(1));
              document.getElementById('target-' + id).innerText = house.targetTemp;
            }
          }

          function togglePower(id) {
            const house = housesData.find(h => h.id === id);
            if (house) {
              house.isOn = !house.isOn;

              const statusEl = document.getElementById('status-' + id);
              const btnEl = document.getElementById('power-btn-' + id);

              statusEl.innerText = house.isOn ? 'Marche (On)' : 'Arrêt (Off)';
              statusEl.style.color = house.isOn ? '#28a745' : '#dc3545';

              btnEl.innerText = house.isOn ? 'Arrêter (Off)' : 'Allumer (On)';
              btnEl.style.backgroundColor = house.isOn ? '#dc3545' : '#007bff';
            }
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
                  isOn: house.isOn
                })
              })
              .then(r => r.json())
              .then(() => {
                const etatTexte = house.isOn ? 'Marche (On)' : 'Arrêt (Off)';
                alert('Validation enregistrée pour ' + house.name + ' — État : ' + etatTexte + ' | Température cible : ' + house.targetTemp + ' °C');
              });
            }
          }
        </script>
      </head>
      <body style="font-family: Arial, sans-serif; margin: 40px;">
        <h1>Gestion du Chauffage - Thermostat</h1>
        <p>Ajustez les températures cibles et l'état Marche/Arrêt pour chaque maison :</p>
        ${housesHtml}
        <p style="margin-top: 20px;"><a href="/">Retour à l'accueil</a></p>
      </body>
    </html>
  `);
});

// --- Route POST /thermostat/update (enregistrement + logs + métriques Datadog) ---
app.post('/thermostat/update', (req, res) => {
  const { id, targetTemp, isOn } = req.body;
  const house = houses.find(h => h.id === Number(id));

  if (!house) {
    logger.warn('Modification thermostat : maison introuvable', { id });
    return res.status(404).json({ error: 'Maison non trouvée' });
  }

  if (typeof targetTemp === 'number') {
    house.targetTemp = targetTemp;
  }
  if (typeof isOn === 'boolean') {
    house.isOn = isOn;
  }

  logger.info('Modification thermostat enregistrée', {
    route: '/thermostat/update',
    houseId: house.id,
    houseName: house.name,
    currentTemp: house.currentTemp,
    targetTemp: house.targetTemp,
    isOn: house.isOn,
    etat: house.isOn ? 'allume' : 'eteint'
  });

  const tags = [`env:production`, `maison:${house.name}`, `etat:${house.isOn ? 'allume' : 'eteint'}`];
  dogstatsd.gauge('thermostat.target_temp', house.targetTemp, tags);
  dogstatsd.gauge('thermostat.is_on', house.isOn ? 1 : 0, tags);

  res.json({ ok: true, house });
});

// Gestionnaire 404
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

// Démarrage du serveur
app.listen(PORT, () => { 
  logger.info(`Serveur démarré avec succès sur le port ${PORT}`, {
    port: PORT,
    service: process.env.DD_SERVICE 
  }); 
});

