<p align="center">
  <img src="public/img/logo.png" alt="LoL Remote logo" width="200">
</p>

<h1 align="center">LoL Remote</h1>

<p align="center">
  <img src="https://img.shields.io/badge/--1h_of_queue_ban_avoided-2fbf71?style=for-the-badge" alt="-1h of queue ban avoided">
  <img src="https://img.shields.io/badge/%2B7_toilet_adventures_during_queue-f5c518?style=for-the-badge" alt="+7 toilet adventures during queue">
</p>

Accept the queue, ban and lock in your champion **from your phone** while you're away from the PC.

No install on the phone and no accounts. A small server runs on your PC, and your phone opens it in the browser over your home Wi-Fi.

> Runes and item sets are out of scope. Use Blitz, Porofessor, etc. for those.

## Features
- **Ready check**: a big ACCEPT / Decline button, plus optional auto-accept with a delay you can cancel.
- **Champ select**: tap a champion to hover it, then press **LOCK IN** or **BAN**. It shows the timer, both teams, picks and bans.
- **Auto-ban / auto-pick** from priority lists per role (top, jungle, mid, bot, support, with `default` as the fallback):
  - *Hover only*: it hovers your best available champion and you confirm.
  - *Hover + lock*: it also locks when the timer drops to N seconds.
  - It skips banned and taken champions and the ones your teammates are hovering, and it never overrides a champion you hovered yourself.
- **Queue**: Find match / Leave queue from the lobby.
- The phone vibrates and beeps when a match is found and when it's your turn, as long as the page stays open.
- 6-digit PIN, and it only accepts connections from your local network.

## Requirements
- Windows PC with the League client
- [Node.js](https://nodejs.org) 18 or newer (LTS is fine)
- Phone on the **same Wi-Fi** as the PC

## Setup
1. Download the repo (**Code → Download ZIP**) and extract it anywhere.
2. Run **`setup-firewall.bat`** once and accept the admin prompt. It lets your phone reach the PC on port 8742 (Private networks only).
   - If Windows marks your home Wi-Fi as *Public*, switch it to *Private*: Settings → Network & internet → Wi-Fi → your network → **Private network**.
3. Start it in one of two ways:
   - **`LoL Remote.bat`**: opens a small app window on the PC with the same controls as the phone. Its **Phone** tab shows the address and PIN. Closing the window stops LoL Remote. Needs Edge, Chrome or Brave (Windows ships with Edge).
   - **`LoL Remote (console).bat`**: the lightest option, just a console window that shows the address and PIN:
     ```
     LoL Remote running. On your phone (same Wi-Fi) open:
       http://192.168.1.50:8742
     PIN: 123456
     ```
4. Open that address on your phone and enter the PIN. You only need to do this once per phone. Tip: *Add to Home screen* gives you an app icon.

Start LoL Remote before or after the League client, in either order. It finds the client on its own, wherever League is installed.

## Settings
Change everything from the **Auto** tab on the phone. Settings are saved in `config.json` next to the server, and that file is created on the first run. To get a new PIN, delete the `"pin"` line and restart. You can also change `"port"` there.

## Troubleshooting
| Problem | Fix |
|---|---|
| The phone can't open the page | Run `setup-firewall.bat`, make sure your Wi-Fi is *Private*, and check that the phone isn't on mobile data or a guest network. |
| "Waiting for League" | Open the League client. If it still doesn't connect, set `"installDir"` in `config.json` to your League folder. |
| "Port 8742 is already in use" | LoL Remote is already running in another window. (`LoL Remote.bat` just opens a window onto it.) |

## How it works
League's client exposes a local API (the LCU API). Blitz, Porofessor and other companion apps use the same API. LoL Remote uses it to read the lobby/champ select state and to send the same actions you'd click yourself. It never touches the game process, memory or files.

## Roadmap
See [ROADMAP.md](ROADMAP.md): an ARAM/Chaos page and lobby creation.

---

## Español (inicio rápido)
1. Instala [Node.js](https://nodejs.org) y descarga este repo (**Code → Download ZIP**).
2. Ejecuta `setup-firewall.bat` una vez y acepta el aviso de administrador. Tu Wi-Fi de casa debe estar en **Privada**.
3. Ejecuta `LoL Remote.bat` (ventana) o `LoL Remote (console).bat` (consola, más ligero). Abre en el móvil la dirección que aparece (pestaña **Phone** en la ventana), con el móvil en la misma Wi-Fi, y escribe el PIN.
4. En **Live** aceptas la partida y baneas/eliges, y en **Auto** configuras la aceptación automática y las listas por rol.

---

LoL Remote isn't endorsed by Riot Games and doesn't reflect the views or opinions of Riot Games or anyone officially involved in producing or managing Riot Games properties. Riot Games and all associated properties are trademarks or registered trademarks of Riot Games, Inc.

MIT License. Use at your own risk.
