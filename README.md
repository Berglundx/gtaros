# GTAros: top-down mayhem in Västerås

A multiplayer, top-down, pixel-art car game in the spirit of the classic overhead crime games.
It is set on a **real map of Västerås**: centrum, Gideonsberg, Östermalm, Kopparlunden and
Malmaberg. Every street, building footprint, Svartån, the railway and the Mälaren shoreline
come from OpenStreetMap data (via Overture Maps).

![](docs/screenshot.png)

## Play

```bash
npm install
npm start               # → http://localhost:8080/
```

Open the URL, pick a name and press **PLAY ONLINE**. Friends on the same network connect to
`http://<your-ip>:8080/`. To play over the internet, run the server on any host with Node 18+
and open port 8080 (or put it behind a reverse proxy that forwards WebSockets on `/ws`).
`BOTS=3` sets how many bots join (default 3), `FRAG_LIMIT=10` sets the score that wins a round,
`COPS=0` turns the police off and `TEAMS=1` plays red against blue.

### Put it online for anyone (no claude.ai account needed)

The server is a plain Node app, so any host that runs Node and passes WebSockets works.
Players just open its address and press **PLAY ONLINE**; everyone on the server shares one world.

- **Render (free, easiest):** [![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/Berglundx/gtaros)
  or on render.com choose **New → Blueprint** and pick this repository. `render.yaml` sets everything up; the game is then
  at `https://gtaros-xxxx.onrender.com/`. The free plan sleeps after 15 minutes with no visitors
  and takes about a minute to wake on the next visit.
- **Any container host (Fly.io, Railway, a VPS):** build the `Dockerfile`; it listens on `PORT`
  (default 8080).

`/healthz` answers `ok` for health checks. The options are environment variables:
`BOTS`, `COPS`, `TEAMS`, `FRAG_LIMIT` (see above).

### Host and join (no server needed)

On the published claude.ai page, one player presses **HOST GAME** and their browser runs the
whole world. Everyone else who has the page open presses **JOIN GAME** and picks the game from
the list, or types its four-letter code (shown at the top right of the host's screen). Up to
8 players per game; several games can run at once.

The options row under the buttons applies to the games you host and to solo play:

- **COPS: ON / OFF**: with cops off there is no police and no wanted level.
- **MODE**: every man for himself, or **TEAMS** (red against blue). Teammates can't hurt each
  other, wear their team's colours, are marked ▲ above their heads, and the first team to
  20 frags wins the round. Bots fill the smaller team. Press **E** at a car a teammate is
  driving to ride along (up to three passengers): you shoot out of the side windows with your
  own weapons while they drive, and **E** gets you out again.
- **BOTS**: 0 to 7 bots.

Hosting needs edit access to the page (the owner always has it); anyone the page is shared
with can join. Keep the host's tab open: when the host leaves, everyone else carries on alone.
The host's world keeps running while its tab is in the background, but browsers may slow it
down there.
Guests send their moves as room presence and the host answers each one with compressed snapshots
(about 2–3 KB, 15 times a second for one guest, down to 4 for seven) on the page's room channel.

**WATCH AUTOPLAY** lets an AI play: it steals cars, drives routes across the city, causes trouble,
flees the police, picks up weapons, hunts the other players, buys car guns at the workshops. **Tap or click the screen** during autoplay to jump to a random place: usually
a landmark (Domkyrkan, Skrapan, Stadshuset, the castle, Djäkneberget, Gideonsberg, Kopparlunden…), sometimes a random street.
Tap **STOP AUTOPLAY** or press a movement key to take over.

**PLAY SOLO** runs the entire world simulation inside the browser, so no server is needed.
`tools/build_web.sh` produces a static `dist/` folder of that single-player version that can be
hosted anywhere.

### Controls

| Key | Action |
| --- | --- |
| WASD / arrows | run (always flat out, no sprint key) / drive |
| Space | in a car: handbrake (drift!) · on foot: jump (clears cars and fences) |
| E / Enter | steal the nearest car / get out |
| F / Ctrl / left click | shoot (mouse aims) / fire the car's weapon / drive-by out of the side windows |
| mouse, Z / X (in the tank) | aim the turret |
| 1–9, Z / X, wheel | switch weapon |
| Q | horn |
| G | siren (in a police car) |
| M | city map |
| Tab | player list |
| T | skip one hour (for everyone in the game) |
| K | sound on/off |
| N | music on/off |
| P | autoplay on/off (the AI plays for you) |
| click / tap (in autoplay) | jump to a new place |
| H | help overlay |

## Features

- **Real Västerås**: about 3.1 × 3.2 km centred on centrum, from the Mälaren shore north to
  Gideonsberg and Skallberget and east to Malmaberg and Viksäng. 4,000 buildings with heights, 6,400 road segments with their real names
  (the street name pops up as you drive), one-way streets, crossings, sidewalks, cobbled squares
  (Stora torget, Fiskartorget…), parks, railway, Svartån and Mälaren. Skrapan towers over
  Kopparbergsvägen.
- **Hills and bridges**: terrain heights come from the Copernicus 30 m elevation model, shown as
  relief shading and contour lines on the ground and the minimap. Cars slow down climbing
  Djäkneberget and roll downhill, and the HUD shows your altitude (▲ metres above sea level). The
  real bridges in the OpenStreetMap data are raised decks with ramps, piers, railings and lamps:
  the E18 runs under the Emausmotet and Rocklundamotet bridges, Strandbron and the footbridges cross
  Svartån, and Mälarbanan crosses on its own bridges. Cars, pedestrians and players drive or walk
  over them or pass underneath; things on different levels never collide, and shots fired on a
  bridge hit what's on the bridge, not the traffic underneath. Multi-level
  interchanges (Emausmotet, Skallbergsmotet, Korsängsmotet, the Kungsängsgatan ramps) have their
  heights solved as one network: slip roads climb at a steady 16 % grade from the ground roads
  they leave, flatten into level plateaus where ramps meet the ring, and you can drive every
  route through them. Decks are drawn layer by layer (shadows, piers, concrete sides, railings,
  asphalt, markings), so a raised roundabout reads as one smooth ring with a single railing on each
  edge instead of overlapping slabs. Buildings whose footprint lies across a drivable road are left out of the
  map (large ones get a passage cut through instead), so no street dead-ends in a wall.
- **Pseudo-3D pixel art**: buildings are extruded with perspective like the classic top-down
  games, with windows per floor, textured roofs, neon signs and sun shadows. Ground textures are
  generated pixel by pixel from the map, styled after how Västerås looks from the air: patchy
  lawns with tufts, mown park stripes, forest floor with leaf litter, cracked and patched asphalt,
  bevelled pavement slabs, cobbled squares, rippled dark-green river and lake water.
- **Lighting & glow**: a Västerås midsummer day/night cycle (sun up ~03:45 to ~22:00, short bright nights) with a lightmap
  for 9,000 street lamps, tail and brake lights, police lightbars, fire and explosions. Headlights
  are raycast through the city: the beams light the street up to 45 m ahead, stop at buildings
  and splash onto the walls they hit, and show as a faint haze. Lit windows spill
  warm light onto the pavement. Lamps, windows, neon and lights feed a two-pass bloom.
- **Summer dusk**: it's always a clear midsummer evening at 22:30, just after sunset, so street
  lamps, lit windows, neon and headlights are on against the purple sky. **T** moves the clock on
  an hour if you want daylight (sun shadows and cloud shadows come back).
- **Pedestrians**: run them over like in the old games. At speed the body is thrown down the street
  in a spray of blood and you leave red tyre tracks; a slow bump knocks them over and they get back
  up and run. Several in a row score DOUBLE SPLAT, TRIPLE SPLAT… up to CARNAGE with cash bonuses.
  Pedestrians dive out of the way when they see you coming, and players on foot get thrown aside.
- **Vehicles**: common Swedish cars (Volvo 240, V70, XC90, Saab 900 Turbo, Saab 9-5, VW Golf,
  Toyota Corolla, Tesla Model Y, VW Transporter, Toyota Hilux, Volvo V70 taxis, Volvo V90 police
  cars and VL city buses), each with its own handling and pixel sprite. The model name flashes up
  when you get in. Rare finds: the Volvo Amazon, an EPA-traktor (top speed 30 km/h) and Volvo BM
  farm tractors that drive anywhere. A **Stridsvagn 122** is hidden at a random dead end somewhere
in the city (a new place every game): it
  is nearly indestructible, rolls right over other vehicles and flattens them into wrecks, knocks down lamp posts, and its turret (mouse, or Z / X) fires
  120 mm shells. Stealing it earns you 3 stars straight away, and it returns a few minutes after
  it is destroyed.
  Cars are fast: a Volvo 240 does about 160 km/h and a Saab 900 Turbo about 245, but the last
  part of the top speed comes slowly. Grass and dirt slow you to about 75 km/h, and a car that
  drives into water stalls and stops dead. Every car leaves tyre marks: faint rubber on asphalt,
  brown ruts on grass and gravel, and black skids when you brake or drift. An analog speedometer
  (scaled to each car's top speed, red zone at the top end) sits in the corner while you drive.
- **Where am I**: the part of town you're in (Centrum, Östermalm, Viksäng, Kopparlunden… 35
  stadsdelar from Overture's neighbourhood data, plus the named squares) stays on screen with the
  street name under it, and a big title card comes up when you cross into a new district.
- **Drive-bys**: in a car without a weapon of its own, shooting fires the gun in your hands out
  of whichever window faces the target: either side window, the windscreen or the rear window.
  The first shot through each window blows the glass out in a shower of shards. The mouse aims;
  with the keyboard it locks onto the nearest rival, police car or pedestrian.
  Rockets, grenades and the flamethrower (a 15 m jet of fire) work too; mind the blast.
  Shooting at other cars smashes the window facing you, and it stays broken: an empty frame
  with teeth of glass round the edge.
- **Shooting and height**: bullets only stop at buildings and at a bridge slab right at gun
  height. You can fire over low ramps and under high bridges, and from a deck nothing but
  buildings gets in the way.
- **Sound**: original chiptune music plays in the background (three tunes plus a faster chase
  theme that kicks in at two wanted stars); **N** turns it on or off. Engines are kept quiet in
  the mix.
- **Gameplay**: carjack anything (drivers get thrown out), drift physics modelled on the real thing (front and rear axles each
  have their own tyre grip: brake while turning and the weight moves onto the nose, the rear
  tyres let go and the tail swings out; hold throttle and steering to keep it sideways, ease off
  the steering to straighten up, or steer the other way to catch it, with counter-steer
  assist so it works on a keyboard; hold brake or handbrake and full lock and the car keeps rotating past 90° for a 180° spin (release the steering to stop it); throttle loads the rear tyres and drives the car forward out of a slide;
  Space is the handbrake), crash damage, burning wrecks and
  explosions, driving into the river sinks your car, pedestrians that walk the sidewalks and
  panic (people caught in gunfire sprint for it, and anyone you wound runs flat out), and traffic AI that follows lanes, respects one-way streets, brakes and overtakes
  parked cars.
- **Wanted level** (unless cops are off): crimes raise your stars. Police cars path-find to you with A*, then officers
  jump out and chase on foot (BFS flow field through the real streets). At 3+ stars they shoot.
  You get BUSTED if they catch you, and the stars fade if you lie low for 15 s.
  Police are kept rare: about one car in 80 in traffic is a patrol, and a chase sends one
  police car per star, four at most.
- **Weapons**: 390 big glowing crates are scattered across the city (more of them near the centre)
  and respawn after 30 s: pistol, machine gun, shotgun, electro gun (arcs up to 27 m that leap over railings, ramps and raised roundabouts, reach
  4.5 m up or down, and zap cars when no one else is in reach), flamethrower, rocket
  launcher, grenades, molotovs, plus health and body armour. Your arsenal resets when you die.
- **Deathmatch**: the first player to reach the frag limit (10 by default) wins the round, then a
  new round starts. Arrows at the screen edge point to every other player with their distance,
  a kill feed and a scoreboard (Tab) show the score, and bots fill up the server.
  In team games the red and blue frags count together, and the first team to 20 wins.
- **Landmarks**: Domkyrkan (brick nave, copper roof and the tall green spire), Skrapan (81 m
  glass tower with a neon crown), Stadshuset with its tower, Skatteskrapan, Västerås slott,
  Gamla vattentornet, Stadshotellet, Konserthuset and more have hand-tuned colours, roof shapes
  and floodlighting at night. Building parts (towers) come from Overture.
- **Jumping**: Space on foot is a running leap, about a metre high and 7–8 m long at full
  sprint: enough to clear a fence or hop sideways over a parked car (cars can't hit you while you
  are in the air). Your shadow stays on the ground while you rise toward the camera, and other
  players see your jumps.
- **Dynamic streets**: 5,600 lamp posts, 2,300 trash cans, 870 benches, 6,000 wooden picket-fence
  panels in long runs (often 30–80 m) that follow streets and paths round gentle bends past
  gardens, parks and fields, with gaps at driveways and crossing paths. On foot a fence stops you
  (you slide along it to the end or a gap) unless you jump it; pedestrians and bots are blocked
  too (bots hop over); in a car you smash straight through, recycling stations (three big containers that spill
  litter when you ram them), roadworks with a striped barrier and a line of cones along the kerb,
  and yellow postboxes that burst into letters. Hit them hard enough and they fly; fence panels
  splinter into loose planks, and a smashed panel no longer blocks anyone. A lamp post you knock down goes dark. Lamps and bollards stop slow cars, but at speed
  you plough through them with barely a scratch (a lamp post at full speed costs about 1–2 % of a car's health) or a slowdown; flattened
  props respawn when nobody is around.
- **Car damage**: cars never flip or roll over; crashes and blasts shove and spin them instead. Any
  car that takes too much damage
  catches fire and burns for 7–10 seconds before it explodes (time to bail out), which can set off
  a chain reaction. Guns chew through cars: a Volvo 240 catches fire after about 18 pistol
  shots or 3 s of machine-gun fire, the electro gun and flamethrower cook them fast, and
  rockets, grenades and the tank wreck them outright. Cars are
  quick: a Saab 900 Turbo tops out around 250 km/h.
- **Traffic AI**: the E18 has traffic too, at motorway speed (about 100 km/h), turning round where
  the motorway leaves the map. Every car drives somewhere: it picks a destination 250–900 m away and takes the
  quickest route (main roads count as faster), then picks the next one, so traffic flows along
  real routes instead of wandering. Drivers read the road ahead and slow to a safe speed for each
  bend in time, keep a gap that grows with speed, take turns through junctions (first come, first
  served), notice crossing cars, overtake only parked cars or wrecks and only with the oncoming
  lane clear, and steer smoothly. Cars stuck out of sight are cleared away. In a test over four
  districts this cut AI crashes from 76 to 18 and erratic turning by about 80%.
- **Scale**: pedestrians are drawn at real size next to the cars (a car is about five people long).
- **Drive-in workshops** at their real addresses: stop on a glowing pad to buy car upgrades:

  | Workshop | Address | Fits | Price |
  | --- | --- | --- | --- |
  | Malma Bilverkstad | Markörgatan 12 | twin bonnet machine guns | $600 |
  | RW Automotive | Pressverksgatan 4 | roof rocket launcher | $1200 |
  | MekoPartner Bilverkstad | Malmabergsgatan 23 | mine dropper | $800 |
  | Preem, Shell | Lögarängsvägen 1, Arosvägen 43 | oil-slick sprayer | $300 |
  | Däckia | Östermalmsgatan 1 | respray: new colour, wanted level cleared | $200 |
  | Mecena Bilservice, Markörens Bilverkstad | Pilgatan 8, Emausgatan 35 | full repair | $150 |

  The names and addresses are real Västerås businesses (from the Overture places data); the game
  is not affiliated with any of them.
- **Loading screen**: drawn straight from the page with no outside files, so it shows on the
  first frame: a pixel car chased down a street by a police car over a real download and
  build progress bar, then it fades into the menu.
- **No dead ends**: a flood fill over the walkable ground finds courtyards and passages sealed by
  buildings; nobody spawns or respawns there and no weapon crates are put there.
- **Multiplayer**: an authoritative world (the Node server, or the host's browser) runs traffic,
  pedestrians, police and the clock. Clients predict their own player and car, interpolate everything else, and only
  receive what is within 170 m.

## How it is built

```
tools/fetch_overture.py   download Overture Maps (OSM) parquet row groups for the bbox
tools/fetch_dem.py        download Copernicus GLO-30 terrain heights for the bbox (public AWS bucket)
tools/geo.py              map extent and projection shared by the build tools
tools/landmarks.py        style landmarks (colours, roofs, spires, towers) and list sightseeing spots
tools/reach.mjs           flood-fill the walkable ground and mark walled-in path nodes (no spawns there)
tools/build_map.py        rasterise to a 0.5 m material grid + JSON (buildings, roads, graphs, lamps, trees,
                          bridge decks cut from road_flags/level_rules, 8 m terrain grid)
tools/build_web.sh        static single-player build → dist/
server/server.js          http + WebSocket server, 30 Hz world tick, 15 Hz snapshots
shared/                   code that runs on both server and client
  map.js                  grid/graph queries, A*, map loader
  physics.js              arcade car physics, collisions
  sim.js                  World: traffic AI, peds, police, bots, deathmatch, props, weather, snapshots
  weapons.js              weapon table, pickups, projectiles
  props.js                street furniture (lamps, bins, benches, bollards, fences, containers, cones…)
  shops.js                drive-in workshops and car weapons
client/                   browser game
  render.js               chunked pixel ground, 3D buildings, lightmap, bloom, particles, weather
  sprites.js              procedural pixel-art sprites
  main.js                 input, prediction, interpolation, combat, HUD, minimap
  autopilot.js            the autoplay AI
  audio.js                WebAudio synth sounds
data/                     generated map (map.json, map-N.png strips for browsers, map.bin.gz for the server)
```

The material grid is both what you see (each 0.5 m cell becomes 2×2 textured pixels) and what you
collide with, so the map and the physics always match.

### Rebuilding or extending the map

The bounding box is set in `tools/geo.py` (`BBOX = (16.526, 59.600, 16.5811, 59.6293)`, about
3.1 × 3.2 km). Widen it to add more of Västerås, then:

```bash
pip install pyarrow shapely pillow numpy rasterio
npm run build-map
```

## Data & licence

Map data © OpenStreetMap contributors, distributed under the ODbL, via the
[Overture Maps Foundation](https://overturemaps.org). Building heights come from the data where
present; elsewhere they are estimated. Google Maps data is not used: its terms do not allow
extracting it. OpenStreetMap is the open equivalent and is very detailed for Västerås.

Terrain: Copernicus DEM GLO-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018,
provided under COPERNICUS by the European Union and ESA. It is a surface model, so the build takes
a low percentile over ~120 m to drop roofs and tree tops, pins Mälaren to 0.7 m and smooths it.
