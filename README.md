# ⚽ Camelias FC

3D football in the browser, from 3 vs 3 up to 10 vs 10. Every player is a real character with their own look, stats, a **special** (Q) and an **ultimate** (E). Play against bots, or online with friends.

## Pitches and game modes

The matches are played at the Campo das Camélias. Each match picks a pitch at random: first the 1º or the 2º campo, then (for the 1º campo) a 50/50 spin between the **renovated** ground and the **old** one, and a random time of day (day, sunset or night).

| Pitch | Size | Look |
|---|---|---|
| 1º Campo · Renovado | 100 × 64 m | Covered stand with black seats, poplars, flats and a crane, slim floodlight masts, yellow and white lines |
| 1º Campo · Antigo | 100 × 64 m | Old concrete terraces with a metal roof, lattice floodlight towers, blue-and-white dugouts, benches on the slope |
| 2º Campo | 60 × 40 m | Fenced synthetic pitch on the hillside, red-and-white dugouts, a path with a railing |

| Mode | Players | Pitch |
|---|---|---|
| 3 vs 3 | up to 6 | Half pitch, one goal with a neutral keeper |
| 5 vs 5 | up to 10 | Half pitch, one goal with a neutral keeper |
| 7 vs 7 | up to 14 | Full pitch, two goals |
| 7 vs 7 · one net | up to 14 | Half pitch, one goal with a neutral keeper |
| 10 vs 10 | up to 20 | Full pitch, two goals |

**One-net rule:** when your team wins the ball, take it back past the line (the front of the big area, 16.5 m from the goal on the 1º campo, drawn across the whole pitch) before you can score. If the other team steals the ball, they have to go back first. A touch that doesn't win the ball doesn't count. The scoreboard shows who can score right now.

Ball out of play: kick-ins from the touchline, corners and goal kicks on the full pitch, and the keeper's ball in one-net games.

## The locker room and the captain

Before every match each team goes to its locker room: white brick walls, open cubbies of glossy black lacquer with a hanger and space for boots, and a floating bench that only touches the floor at its ends. Two corridors lead to the showers and the toilets. On the wall, a whiteboard shows everyone's picture.

- Walk with **WASD** and look with the mouse. **Click a teammate's picture** on the board to vote for captain (you can't vote for yourself). Online, everyone also clicks the **game mode** they want; only modes that fit everybody are offered.
- You have **30 seconds**. When everyone presses **I'm ready**, it ends early.
- When the time is up, the camera turns to the board and the winner gets the gold **C**.
- **Most votes wins.** In a tie, whoever was voted for first wins. No votes means a random captain. If you are the only person on your team, you are the captain.
- Against the computer, it's a short 8-second visit (press **Skip** or Enter to go straight to the pitch).

## Captains on the pitch

The captain wears a **white armband with a C** on the left arm. There is also a **C** next to their name tag, on the minimap and in the bottom HUD.

- **Kick-off ritual (8 seconds):** the two captains meet at the centre spot and shake hands while their teammates clap. One captain tosses a coin and the other watches it land. The team that wins the toss kicks off the 1st half, and the other team kicks off the 2nd half. Then both captains do their signature move. Against the computer, Enter skips it.
- **Signature celebration:** when a team scores, its captain does their own celebration. The scorer celebrates too.
- **Trophy lift:** at full time the winning captain walks to the middle and lifts a gold cup. Their teammates gather round to celebrate, and the losing team looks down. A draw has no trophy.

| # | Player | Signature |
|---|---|---|
| 1 | Duarte | The Wall: arms out wide, then a big clap of the gloves |
| 2 | Jari | Glove Kiss: kisses the glove, then points both arms at the sky |
| 3 | Diego | Knee Slide: slides on his knees, arms wide, head back |
| 4 | Vitor | The Archer: draws an invisible bow and lets the arrow fly |
| 5 | Vieira | The Salute: stands tall and salutes the crowd |
| 6 | Guilherme | The Conductor: conducts the fans like an orchestra |
| 7 | Sendas | Spin & Point: a full spin, then points both arms at the fans |
| 8 | Martim | Double Flex: shows off both biceps |
| 9 | Vinícius | Samba: quick samba feet, swinging hips and rolling arms |
| 10 | Helio | Shhh: finger on the lips to quiet the away fans |
| 11 | Mohammed | The Rocket: crouches down, then blasts off with arms up |
| 12 | Breno | Crest Thump: thumps the badge twice, then points at the crowd |
| 13 | Rafael | Heart Hands: makes a heart above his head, swaying |
| 14 | Rogerio | The Robot: stiff robot moves, one pose after another |
| 15 | Gustavo | The Surfer: rides a wave, arms out for balance |
| 16 | Enzo | Lion Roar: crouches with claws out and roars |
| 17 | Luís | Take a Bow: a theatrical bow to the crowd |
| 18 | Miranda | Binoculars: hands round the eyes, scanning the stands |
| 19 | Leonardo Martins | Chef's Kiss: kisses the fingertips and throws the kiss out |
| 20 | Santiago | Starfish: jumps into a star shape again and again |

## Play against the computer

No install needed. Open `index.html` in a browser, or use the hosted page. Pick a player and press **Start match**. You visit the locker room first, then kick off.


## Play online with friends

Online matches need the game server, a small Node.js program in `server/`. It serves the game **and** runs the matches.

1. Install [Node.js](https://nodejs.org) (version 18 or newer).
2. In this folder run:

```bash
npm install
```

```bash
npm start
```

3. The server prints its addresses:

```
⚽ Camelias FC server running
   This computer:  http://localhost:8080
   Same Wi-Fi:     http://192.168.1.20:8080
```

4. Open that address. Friends on the same Wi-Fi open the **Same Wi-Fi** address.
5. Click **Play online**, then **Create a room**, and share the 4-letter code. Friends type the code and press **Join**.
6. In the lobby everyone picks a player and a team and presses **Ready**. The host chooses the default game mode, the match length, the bots' level and whether bots fill the empty places, then presses **Start match**.
7. Both teams go to their locker rooms for 30 seconds to vote for a captain and a game mode (see above). If nobody votes for a mode, the host's default is played. Then the server picks the pitch and the time of day, and the match starts. Up to 20 people fit in a room.

If you lose the connection, press **Join** with the same code to get your player back. A bot plays for you while you're away.

### Why doesn't online work on the Vercel page?

Vercel only hosts *static files*. It can't keep a game server running, so it can't host WebSockets. You have two options:

- **Easiest:** run `npm start` on a computer and open the address it prints, as described above.
- **On the internet:** deploy this repository to a host that runs Node.js servers (for example Render, Railway or Fly.io) with the start command `npm start`. Then open that site, or put its address in **Play online → Server** on the Vercel page, for example `wss://your-server.onrender.com`.
  - A page on `https://` must use a `wss://` server address.
  - On the server, you can set `ALLOWED_ORIGINS=https://your-game.vercel.app` so only your page can connect.

Server settings (all optional): `PORT` (default 8080), `HOST`, and `ALLOWED_ORIGINS`.

## Controls

| Keyboard & mouse | |
|---|---|
| Mouse | Look & aim (look up = higher shot) |
| W A S D | Move (relative to the camera) |
| Shift | Sprint (uses stamina) |
| Hold left click | Charge a shot. Hold A/D while charging to curl it |
| Left click without the ball | Slide tackle |
| Right click | Pass (hold for a lob). Without the ball: call for a pass |
| Space | Jump / header. Keeper: dive |
| Q · E | Special · Ultimate |
| V · C · Wheel | 1st/3rd person · re-centre camera · zoom |

Gamepads and touch screens work too. Press **H** in a match to see all controls.

## How the code is organised

```
shared/          The game itself. Runs in the browser AND on the server.
  constants.js     Physics numbers, match rules
  maps.js          The pitches (real sizes and lines), game modes, formations
  locker.js        Locker-room rules: floor plan, timers, vote counting
  characters.js    The 20 characters: stats, looks, abilities
  abilities.js     What every special and ultimate actually does
  engine.js        The match: players, ball physics, bots, goals
js/              Only for the browser
  venue.js         The 3D grounds: stands, fences, floodlights, trees, sky
  locker.js        The 3D locker room, the whiteboard and the vote
  render3d.js      Three.js scene, players, ball and camera
  humans.js        The 3D players and their animations
  input.js         Keyboard, mouse, gamepad and touch
  ui.js            Menus, character select, HUD
  net.js           Online connection, smoothing and prediction
  online.js        Online menus (rooms and lobby)
  audio.js         Sound effects (made in code, no sound files)
  game.js          Starts matches and runs the main loop
server/server.js Node.js server: game files + online rooms
css/style.css    All colours are at the top (:root)
```

### How online play works

- **The server is in charge.** It runs the real match with `shared/engine.js` at 60 steps a second. Players only send their controls, so nobody can cheat by editing their browser.
- **Snapshots.** 20 times a second the server sends everyone the positions of all players and the ball.
- **Interpolation.** Other players are drawn about 0.1 s in the past, blending smoothly between two snapshots.
- **Prediction.** Your own player moves the moment you press a key: the browser runs the same movement code as the server. When the server's answer arrives, any small difference fades away.

## Changing things

- **A character's look** (hair, beard, height, build, boots, stronger foot): the `look` field in `shared/characters.js`.
- **Stats and ability numbers:** also in `shared/characters.js`. For example, change `duration` or a value in `params`.
- **How an ability works:** `shared/abilities.js`. Every ability is one effect with `start`, `tick` and `end`, plus a `bot` rule for when the computer uses it.
- **Colours:** the variables at the top of `css/style.css`. In-game kit colours are in `js/humans.js`.
- **Pitch sizes, lines and game modes:** `shared/maps.js`. The 2º campo's size is an estimate, so change `length` and `width` there if you measure it.
- **The look of a ground** (stands, trees, buildings, floodlights) and the times of day: `js/venue.js`.
- **Captain celebrations:** each player's signature move is one `case` in `poseSignature` in `js/humans.js`. The names are in `SIGNATURES` in the same file. The ritual timings and the ceremony length are `MATCH.ritual` and `MATCH.ceremony` in `shared/constants.js`.
- **The locker room:** its size and floor plan (`ROOM`) and the vote times (`TIME`) are in `shared/locker.js`; how it looks (bricks, lacquer, lights, the whiteboard) is in `js/locker.js`.
