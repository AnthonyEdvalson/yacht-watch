import "dotenv/config";
import { createServer } from "http";
import { readFileSync } from "fs";
import WebSocket from "ws";

const PORT = 3000;
const API_KEY = process.env.AISSTREAM_API_KEY;

if (!API_KEY) {
  console.error("AISSTREAM_API_KEY not set in .env");
  process.exit(1);
}

const ships = new Map();
const safetyMessages = [];

function getShip(mmsi) {
  if (!ships.has(mmsi)) ships.set(mmsi, { mmsi });
  return ships.get(mmsi);
}

function applyMeta(ship, meta) {
  if (meta.ShipName && meta.ShipName.trim()) ship.name = meta.ShipName.trim();
  ship.lat = meta.latitude;
  ship.lon = meta.longitude;
  ship.t = Date.now();
}

function applyPosition(ship, r) {
  ship.lat = r.Latitude;
  ship.lon = r.Longitude;
  ship.speed = r.Sog ?? null;
  ship.course = r.Cog ?? null;
  ship.heading = r.TrueHeading === 511 ? null : r.TrueHeading;
  ship.t = Date.now();
}

const NAV_STATUSES = [
  "underway/engine", "at anchor", "not under command", "restricted maneuverability",
  "constrained by draught", "moored", "aground", "fishing", "underway/sailing",
  "reserved", "reserved", "reserved", "reserved", "reserved", "ais-sart", "default",
];

const ais = new WebSocket("wss://stream.aisstream.io/v0/stream");

ais.on("open", () => {
  console.log("connected to aisstream");
  ais.send(JSON.stringify({
    APIkey: API_KEY,
    BoundingBoxes: [[[37.43, -122.76], [39.18, -121.83]]],
    FilterMessageTypes: [
      "PositionReport",
      "ShipStaticData",
      "StandardClassBPositionReport",
      "ExtendedClassBPositionReport",
      "StaticDataReport",
      "SafetyBroadcastMessage",
    ],
  }));
});

ais.on("message", (data) => {
  const msg = JSON.parse(data);
  const meta = msg.MetaData;
  const type = msg.MessageType;
  const body = msg.Message?.[type];
  if (!body) return;

  const mmsi = body.UserID ?? meta?.MMSI;
  if (!mmsi) return;

  const ship = getShip(mmsi);
  if (meta) applyMeta(ship, meta);

  if (type === "PositionReport") {
    applyPosition(ship, body);
    ship.navStatus = NAV_STATUSES[body.NavigationalStatus] ?? null;
    ship.rateOfTurn = body.RateOfTurn ?? null;
  } else if (type === "StandardClassBPositionReport") {
    applyPosition(ship, body);
  } else if (type === "ExtendedClassBPositionReport") {
    applyPosition(ship, body);
    if (body.Name?.trim()) ship.name = body.Name.trim();
    if (body.Type) ship.shipType = body.Type;
  } else if (type === "ShipStaticData") {
    if (body.Name?.trim()) ship.name = body.Name.trim();
    if (body.CallSign?.trim()) ship.callSign = body.CallSign.trim();
    if (body.ImoNumber) ship.imo = body.ImoNumber;
    if (body.Type) ship.shipType = body.Type;
    if (body.Destination?.trim()) ship.destination = body.Destination.trim().replace(/@+/g, "");
    if (body.MaximumStaticDraught) ship.draught = body.MaximumStaticDraught;
    if (body.Dimension) {
      const d = body.Dimension;
      ship.length = d.A + d.B || null;
      ship.beam = d.C + d.D || null;
    }
    if (body.Eta) {
      const e = body.Eta;
      if (e.Month && e.Day) ship.eta = { month: e.Month, day: e.Day, hour: e.Hour, minute: e.Minute };
    }
  } else if (type === "StaticDataReport") {
    if (body.ReportA?.Valid && body.ReportA.Name?.trim()) ship.name = body.ReportA.Name.trim();
    if (body.ReportB?.Valid) {
      const b = body.ReportB;
      if (b.CallSign?.trim()) ship.callSign = b.CallSign.trim();
      if (b.ShipType) ship.shipType = b.ShipType;
      if (b.Dimension) {
        ship.length = b.Dimension.A + b.Dimension.B || null;
        ship.beam = b.Dimension.C + b.Dimension.D || null;
      }
    }
  } else if (type === "SafetyBroadcastMessage") {
    safetyMessages.push({ mmsi, text: body.Text, t: Date.now() });
    if (safetyMessages.length > 100) safetyMessages.shift();
  }
});

ais.on("error", (e) => console.error("aisstream error:", e.message));
ais.on("close", () => console.log("aisstream disconnected"));

createServer((req, res) => {
  if (req.url === "/api/ships") {
    // const recent = [...ships.values()]
    //   .sort((a, b) => b.t - a.t)
    //   .slice(0, 50);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ count: ships.size, ships: [...ships.values()], safetyMessages }));
  } else if (req.url === "/" || req.url === "/index.html") {
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(readFileSync("index.html"));
  } else {
    res.writeHead(404);
    res.end();
  }
}).listen(PORT, () => console.log(`http://localhost:${PORT}`));
