# Driving in Soest 3D

[![Play online](https://img.shields.io/badge/play-online-2ea44f?style=flat-square)](https://soest-game-developers.github.io/driving-in-soest-3d/)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](LICENSE)
[![Built with Three.js](https://img.shields.io/badge/three.js-vendored-000000?style=flat-square)](https://threejs.org/)

**Play in the browser: [soest-game-developers.github.io/driving-in-soest-3d](https://soest-game-developers.github.io/driving-in-soest-3d/)**

![Driving in Soest 3D](docs/screenshot.jpg)

An open-world 3D driving game set in Soest (Utrecht), built with Three.js.
It is a remake of [leonardran/driving-in-soest](https://github.com/leonardran/driving-in-soest),
the original 2D SVG game — same town, same taxi premise, but a real 3D world
with streets you can drive, traffic, people, police and a day/night cycle.

No build step, no dependencies to install: one `index.html` and a folder of
plain ES modules.

## Playing

- **Taxi carrière** — passengers hail you, you pick them up and drop them off.
  Fares, tips and a rating; speeding through corners costs you the tip.
- **Vrij rijden** — the whole town, every car, no clock. Use the phone to pick
  a vehicle, drop a waypoint on the map and navigate there.

### Controls

| Key | Action |
| --- | --- |
| `W` `A` `S` `D` / arrows | drive |
| `Shift` | boost |
| `Space` | handbrake |
| `E` | get in / out of the car |
| `C` | camera: chase, bonnet, far |
| `M` | phone map |
| `P` | phone |
| `R` | next radio station |
| `H` | horn |
| `N` | jump three hours ahead |
| `Esc` | pause / close the phone |

## What is in the box

- **The town** — the street grid of the original game turned into a road graph
  in metres: crossings, kerbs, cycle lanes, zebra crossings, street lamps,
  driveways, garden fences, wheelie bins, bikes, benches and bus stops.
- **Landmarks** — Oude Kerk with its tower, Molen De Windhond with turning
  sails, the water tower, Paleis Soestdijk, three stations, the shopping
  centre, the garage and the emergency services.
- **Cars** — lofted hulls with the floor rising over each wheel so the wheels
  sit in real arches, a cabin that tumbles home towards the roof, pillars
  laid as strips between separate panes of glass, and a dark interior behind
  them. Mirrors, chrome belt trim, door seams and handles, wipers, side
  repeaters, a shark-fin aerial, plates in a recess and emissive lights. The
  taxi and the emergency vehicles get see-through glazing as a second mesh;
  traffic and parked cars keep it baked into the paint. Ten-spoke wheels with
  tread blocks sit in front of a brake disc and caliper. Taxi, compact,
  estate, van, GTI, classic, police, ambulance and fire engine, all with
  their own handling.
- **Physics** — a bicycle model with grip-limited lateral scrub, weight
  transfer, handbrake slides, and circle-vs-box collision with the city. A
  parked taxi takes no shove from passing traffic.
- **Life** — AI traffic that keeps a time headway and queues behind you, gives
  way to the car nearest the crossing at a junction, overtakes only when the
  other way is clear, and is put on the road around you in both directions so
  the street is never a conveyor belt. Parked cars along every kerb,
  pedestrians and cyclists, police that chase you when you misbehave.
- **Navigation** — A* over the road graph, turn-by-turn instructions, blue
  chevrons painted on the road, and a rotating radar minimap.
- **Time** — a full day/night cycle: sun path, sky gradient, stars, lamp glow,
  lit windows and headlights.
- **EuroClix adverts** — billboards along the verges, lit after dark, and a
  corner pop-up you can claim for a small cash bonus, dismiss, or switch off
  under the phone's options.
- **Sound** — procedural engine, tyre scrub, sirens, horn and UI sounds, plus
  four radio stations that play generated music: a band per station with its
  own tempo, key and melody, rewritten every few bars so it does not repeat.

Everything is made at runtime. The streets are read from the original map in
`src/world/data.js`, the textures are painted into canvases, the cars are
lofted from profiles, the music is synthesised note by note and the engine is
two oscillators. The only file in `vendor/` is Three.js.

## Running it locally

ES modules do not load from `file://`, so serve the folder over HTTP:

```sh
python3 -m http.server 8080
```

Then open <http://localhost:8080>. There is nothing to install and nothing to
build: edit a file, reload the page.

The pause menu (`Esc`) has a time-of-day slider, so there is no need to wait
for the sun.

## Project layout

| Path | What is in it |
| --- | --- |
| `index.html` | the page: HUD, phone, pause menu and the import map |
| `src/main.js` | boot, the game loop, the camera and the two modes |
| `src/core/` | geometry helpers, collision and maths |
| `src/world/` | the town: map data, road graph, buildings, landmarks, sky, props, adverts and painted textures |
| `src/vehicles/` | the procedural car models and the vehicle physics |
| `src/gameplay/` | traffic, pedestrians, taxi missions, police and navigation |
| `src/ui/` | HUD, phone, minimap, audio, radio music and the pop-up |
| `src/styles/` | the stylesheet |
| `src/assets/` | the EuroClix mark |
| `radio/` | the old station loops, unused since the radio became live |
| `vendor/` | Three.js |
| `docs/` | the screenshot above |

## License

[MIT](LICENSE).

## Credits

Original 2D game and the map of Soest: **leonardran**.
3D remake: a fan project by [Soest Game Developers](https://github.com/Soest-Game-Developers).
Built with [Three.js](https://threejs.org/).
