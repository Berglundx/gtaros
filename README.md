# AROS CITY: top-down mayhem in Västerås

A multiplayer, top-down, pixel-art car game in the spirit of the classic overhead crime games.
It is set on a **real map of Västerås centrum**: every street, building footprint, Svartån, the
railway and the Mälaren shoreline come from OpenStreetMap data (via Overture Maps).

![](docs/screenshot.png)

## Play

```bash
npm install
npm start               # → http://localhost:8080/
```

Open the URL, pick a name and press **PLAY ONLINE**. Friends on the same network connect to
`http://<your-ip>:8080/`. To play over the internet, run the server on any host with Node 18+
and open port 8080 (or put it behind a reverse proxy that forwards WebSockets on `/ws`).

**WATCH AUTOPLAY** lets an AI play: it steals cars, drives routes across the city, causes trouble,
flees the police and cycles the weather. Tap **STOP AUTOPLAY** or press any key to take over.

**PLAY OFFLINE** runs the entire world simulation inside the browser, so no server is needed.
`tools/build_web.sh` produces a static `dist/` folder of that single-player version that can be
hosted anywhere.

### Controls

| Key | Action |
| --- | --- |
| WASD / arrows | walk / drive |
| Shift | run |
| Space | handbrake (drift!) |
| E / Enter | steal the nearest car / get out |
| F / Ctrl / left click | shoot (mouse aims on foot) |
| Q | horn |
| G | siren (in a police car) |
| M | city map |
| Tab | player list |
| N | change weather (for everyone on the server) |
| T | skip one hour |
| K | sound on/off |
| P | autoplay on/off (the AI plays for you) |
| H | help overlay |

## Features

- **Real Västerås**: 2,161 buildings with heights, 2,389 road segments with their real names
  (the street name pops up as you drive), one-way streets, crossings, sidewalks, cobbled squares
  (Stora torget, Fiskartorget…), parks, railway, Svartån and Mälaren. Skrapan towers over
  Kopparbergsvägen.
- **Pseudo-3D pixel art**: buildings are extruded with perspective like the classic top-down
  games, with windows per floor, textured roofs, neon signs and sun shadows. Ground textures are
  generated pixel by pixel from the map.
- **Lighting & glow**: a December day/night cycle (sunset ~14:45, long nights) with a lightmap
  for street lamps, headlight cones, tail and brake lights, police lightbars, fire and explosions.
  Lit windows and neon feed a bloom pass.
- **Weather**: snow that settles on streets and roofs and records tyre tracks and footprints,
  rain with wet reflective asphalt and puddles, thunderstorms with lightning, and fog rolling over
  the city. Snow also makes the cars slide.
- **Gameplay**: carjack anything (drivers get thrown out), 8 vehicle types (sedan, compact,
  sport, taxi, van, pickup, police, bus), drift physics, crash damage, burning wrecks and
  explosions, driving into the river sinks your car, pedestrians that walk the sidewalks and
  panic, and traffic AI that follows lanes, respects one-way streets, brakes and overtakes
  parked cars.
- **Wanted level**: crimes raise your stars. Police cars path-find to you with A*, then officers
  jump out and chase on foot (BFS flow field through the real streets). At 3+ stars they shoot.
  You get BUSTED if they catch you, and the stars fade if you lie low.
- **Multiplayer**: an authoritative Node server runs traffic, pedestrians, police, weather and
  the clock. Clients predict their own player and car, interpolate everything else, and only
  receive what is within 170 m.

## How it is built

```
tools/fetch_overture.py   download Overture Maps (OSM) parquet row groups for the bbox
tools/build_map.py        rasterise to a 0.5 m material grid + JSON (buildings, roads, graphs, lamps, trees)
tools/build_web.sh        static single-player build → dist/
server/server.js          http + WebSocket server, 30 Hz world tick, 15 Hz snapshots
shared/                   code that runs on both server and client
  map.js                  grid/graph queries, A*, map loader
  physics.js              arcade car physics, collisions
  sim.js                  World: traffic AI, peds, police, weather, events, snapshots
client/                   browser game
  render.js               chunked pixel ground, 3D buildings, lightmap, bloom, particles, weather
  sprites.js              procedural pixel-art sprites
  main.js                 input, prediction, interpolation, HUD, minimap
  audio.js                WebAudio synth sounds
data/                     generated map (map.json, map.png for browsers, map.bin.gz for the server)
```

The material grid is both what you see (each 0.5 m cell becomes 2×2 textured pixels) and what you
collide with, so the map and the physics always match.

### Rebuilding or extending the map

The bounding box is set at the top of `tools/fetch_overture.py` and `tools/build_map.py`
(`BBOX = (16.526, 59.600, 16.570, 59.6205)`, about 2.5 × 2.3 km around centrum). Widen it to
add more of Västerås, then:

```bash
pip install pyarrow shapely pillow numpy
npm run build-map
```

## Data & licence

Map data © OpenStreetMap contributors, distributed under the ODbL, via the
[Overture Maps Foundation](https://overturemaps.org). Building heights come from the data where
present; elsewhere they are estimated. Google Maps data is not used: its terms do not allow
extracting it. OpenStreetMap is the open equivalent and is very detailed for Västerås.
