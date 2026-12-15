// 1. Initialisation de l'APM Datadog (OBLIGATOIREMENT EN PREMIER)
const tracer = require('dd-trace').init({
  logInjection: true,
  plugins: true
});

const express = require('express');
const StatsD = require('hot-shots');
const winston = require('winston');

const app = express();
const PORT = process.env.PORT || 3000;
const WINDOW_MINUTES = 5;

const dogstatsd = new StatsD({
  host: process.env.DD_AGENT_HOST || 'localhost',
  port: 8125
});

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

app.use(express.json());

const VALID_ENERGY_STATUSES = ['allume', 'eteint', 'surconsommation', 'coupure_courant'];
const VALID_EQUIPMENTS = ['chauffage', 'television', 'eclairage'];

function createDefaultHouses() {
  return [1, 2, 3, 4].map((id) => ({
    maisonId: String(id),
    name: `Maison ${id}`,
    profile: { rooms: 5, occupants: 3, country: 'FR' },
    statut: 'allume',
    metricsSent: true,
    windowMinutes: WINDOW_MINUTES,
    initialValue: 0,
    activeWattsTotal: 0,
    estimated5MinKwh: 0,
    totalCumulativeKwh: 0,
    updatedAt: new Date().toISOString(),
    equipments: {
      chauffage: { label: 'Chauffage', on: true, watts: 0, nominalWatts: 1500, estimated5MinKwh: 0 },
      television: { label: 'Télévision', on: true, watts: 0, nominalWatts: 120, estimated5MinKwh: 0 },
      eclairage: { label: 'Éclairage', on: true, watts: 0, nominalWatts: 160, estimated5MinKwh: 0 }
    }
  }));
}

let energyHouses = createDefaultHouses();

function computeHouseSnapshot(house, { accumulate = true } = {}) {
  const statut = VALID_ENERGY_STATUSES.includes(house.statut) ? house.statut : 'allume';
  const isPowerCut = statut === 'coupure_courant';
  const metricsSent = !isPowerCut;

  const baseEquipments = {
    chauffage: {
      label: 'Chauffage',
      on: house.equipments?.chauffage?.on ?? true,
      nominalWatts: house.equipments?.chauffage?.nominalWatts ?? 1500
    },
    television: {
      label: 'Télévision',
      on: house.equipments?.television?.on ?? true,
      nominalWatts: house.equipments?.television?.nominalWatts ?? 120
    },
    eclairage: {
      label: 'Éclairage',
      on: house.equipments?.eclairage?.on ?? true,
      nominalWatts: house.equipments?.eclairage?.nominalWatts ?? 160
    }
  };

  let statusMultiplier = 1;
  if (statut === 'surconsommation') {
    statusMultiplier = 2.5;
  } else if (statut === 'eteint' || isPowerCut) {
    statusMultiplier = 0;
  }

  const equipments = {};
  let activeWattsTotal = 0;
  let estimated5MinKwh = 0;

  for (const key of VALID_EQUIPMENTS) {
    const eqCfg = baseEquipments[key];
    const isEqActive = !isPowerCut && Boolean(eqCfg.on) && statusMultiplier > 0;
    const jitter = isEqActive ? (0.85 + Math.random() * 0.3) : 0;
    const watts = Number((eqCfg.nominalWatts * statusMultiplier * jitter).toFixed(2));
    const eqKwh = Number(((watts / 1000) * (WINDOW_MINUTES / 60)).toFixed(6));

    equipments[key] = {
      label: eqCfg.label,
      on: Boolean(eqCfg.on),
      watts,
      nominalWatts: eqCfg.nominalWatts,
      estimated5MinKwh: eqKwh
    };

    activeWattsTotal = Number((activeWattsTotal + watts).toFixed(2));
    estimated5MinKwh = Number((estimated5MinKwh + eqKwh).toFixed(6));
  }

  if (accumulate && metricsSent) {
    house.totalCumulativeKwh = Number((house.totalCumulativeKwh + estimated5MinKwh).toFixed(6));
  }

  house.statut = statut;
  house.metricsSent = metricsSent;
  house.windowMinutes = WINDOW_MINUTES;
  house.activeWattsTotal = activeWattsTotal;
  house.estimated5MinKwh = estimated5MinKwh;
  house.equipments = equipments;
  house.updatedAt = new Date().toISOString();

  // Arrêt de l'envoi des métriques pour la maison en coupure électrique
  if (metricsSent) {
    const tags = [
      'env:production',
      `maison:${house.maisonId}`,
      `statut:${house.statut}`
    ];
    dogstatsd.gauge('back.conso_energie.5min_kwh', house.estimated5MinKwh, tags);
    dogstatsd.gauge('back.conso_energie.watts', house.activeWattsTotal, tags);

    for (const key of VALID_EQUIPMENTS) {
      dogstatsd.gauge('back.conso_energie.equipement.watts', equipments[key].watts, [
        ...tags,
        `equipement:${key}`
      ]);
    }
  }

  return { ...house, equipments: { ...equipments } };
}

app.get('/back_appel', (req, res) => {
  res.send(`OK depuis ${process.env.DD_SERVICE || 'my-back-app'}`);
});

app.get('/Maison/temperature', (req, res) => {
  const id = String(req.query.id || '1');
  res.json({ id, currentTemp: 20.0, temperature: 20.0 });
});

app.post('/Maison/temperature/cible', (req, res) => {
  res.json({ ok: true, received: req.body || {} });
});

app.get('/conso_energie', (req, res) => {
  if (req.query.init !== undefined) {
    energyHouses = createDefaultHouses();
  }

  const filterId = req.query.id ? String(req.query.id) : null;
  const targetList = filterId
    ? energyHouses.filter((h) => h.maisonId === filterId)
    : energyHouses;

  if (targetList.length === 0) {
    return res.status(404).json({ error: `Maison ${filterId} introuvable` });
  }

  const snapshots = targetList.map((h) => computeHouseSnapshot(h, { accumulate: true }));

  logger.info('[Back] GET /conso_energie', {
    count: snapshots.length,
    filterId
  });

  if (filterId) {
    return res.json(snapshots[0]);
  }

  res.json({
    windowMinutes: WINDOW_MINUTES,
    houses: snapshots
  });
});

app.post('/conso_energie/statut', (req, res) => {
  const id = String(req.body?.id ?? '');
  const nextStatut = String(req.body?.statut ?? '');

  if (!VALID_ENERGY_STATUSES.includes(nextStatut)) {
    return res.status(400).json({ error: 'Statut invalide' });
  }

  const house = energyHouses.find((h) => h.maisonId === id);
  if (!house) {
    return res.status(404).json({ error: `Maison ${id} introuvable` });
  }

  const ancienStatut = house.statut;
  house.statut = nextStatut;
  const snapshot = computeHouseSnapshot(house, { accumulate: false });

  logger.info('[Back] POST /conso_energie/statut mis à jour', {
    maisonId: house.maisonId,
    ancienStatut,
    nouveauStatut: house.statut,
    metricsSent: house.metricsSent
  });

  res.json({
    ok: true,
    house: snapshot
  });
});

app.post('/conso_energie/equipement', (req, res) => {
  const id = String(req.body?.id ?? '');
  const equipmentKey = String(req.body?.equipment ?? '');
  const on = Boolean(req.body?.on);

  if (!VALID_EQUIPMENTS.includes(equipmentKey)) {
    return res.status(400).json({ error: 'Équipement invalide' });
  }

  const house = energyHouses.find((h) => h.maisonId === id);
  if (!house) {
    return res.status(404).json({ error: `Maison ${id} introuvable` });
  }

  if (!house.equipments[equipmentKey]) {
    return res.status(404).json({ error: 'Équipement introuvable' });
  }

  house.equipments[equipmentKey].on = on;
  const snapshot = computeHouseSnapshot(house, { accumulate: false });

  logger.info('[Back] POST /conso_energie/equipement mis à jour', {
    maisonId: house.maisonId,
    equipment: equipmentKey,
    on,
    activeWattsTotal: snapshot.activeWattsTotal
  });

  res.json({
    ok: true,
    house: snapshot
  });
});

app.listen(PORT, () => {
  logger.info(`Backend démarré sur le port ${PORT}`, {
    port: PORT,
    service: process.env.DD_SERVICE || 'my-back-app'
  });
});
