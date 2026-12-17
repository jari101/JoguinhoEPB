# ⚽ Camelias FC

5-a-side 3D football in the browser. Every player is a real character with their own look, stats, a **special** (Q) and an **ultimate** (E). Play against bots, or online with friends.

## Play against the computer

No install needed. Open `index.html` in a browser, or use the hosted page. Pick a player and press **Start match**.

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
6. In the lobby everyone picks a player and a team and presses **Ready**. The host chooses the match length and the bots' level, then presses **Start match**. Empty places are filled with bots.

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
  constants.js     Pitch size, physics numbers, match rules
  characters.js    The 20 characters: stats, looks, abilities
  abilities.js     What every special and ultimate actually does
  engine.js        The match: players, ball physics, bots, goals
js/              Only for the browser
  render3d.js      Three.js stadium, ball and camera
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
