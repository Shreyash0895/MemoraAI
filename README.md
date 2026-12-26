# MemoraAI

**AI-driven cognitive and safety assistance for Alzheimer's patients.** *When memory fades, guidance remains.*

MemoraAI is a wearable badge plus a caregiver web app. The badge recognizes familiar faces and speaks who they are, reminds the patient about medicines, tracks location against a safe zone, and has an SOS button. Caregivers see everything on a dashboard and get alerts. The patient gets a simple, calm screen of their own.

> **Academic prototype** by Group ECE-13, Department of Electronics & Telecommunication Engineering, Modern College of Engineering, Pune. It is not a medical device. Medicine names and doses in the demo data are samples. Always follow the doctor's prescription.

![MemoraAI architecture](docs/images/architecture.svg)

## Contents

- [What works today](#what-works-today)
- [Quick start](#quick-start)
- [How a caregiver uses it](#how-a-caregiver-uses-it)
- [Face recognition](#face-recognition)
- [Alerts and monitoring](#alerts-and-monitoring)
- [Patient screen](#patient-screen-companion-mode)
- [Calming assistance](#calming-assistance)
- [Family alerts](#family-alerts)
- [Fall detection](#fall-detection)
- [Badge firmware](#badge-firmware)
- [Mobile app support](#mobile-app-support)
- [Badge API](#badge-api)
- [Project structure](#project-structure)
- [Configuration](#configuration)
- [Database](#database)
- [Security](#security)
- [Google Maps](#google-maps)
- [Development tips](#development-tips)
- [Troubleshooting](#troubleshooting)
- [Known limits and roadmap](#known-limits-and-roadmap)

## What works today

| Area | What it does |
|---|---|
| Accounts | Register, sign in, sign out, session cookie, passwords stored as bcrypt hashes, lockout messaging |
| Dashboard | Overview, Alerts, Medicines, People, Location, Analytics, Settings |
| Safe zone | Home location and radius per caregiver. One alert when the patient leaves, checked on the server |
| Medicines | Schedule, mark taken, missed-dose alerts in the patient's time zone |
| Face recognition | Family and friends with photos. Strict matching. The badge gets a sentence to speak |
| Patient screen | A simple dashboard for the patient: date and time, what is next, my day, medicines, who is here, my people, a message from the caregiver, "Take me home", "Call", "I need help" |
| Daily plan | The caregiver plans meals, walks, visits and appointments. They show on the patient screen and the badge can read them out |
| Calming assistance | "I feel worried" button: guided breathing, loved ones, optional seated stretches. Tells the caregiver if they are still worried |
| Family alerts | SOS, falls, leaving the safe zone and "still worried" are sent to family members' phones (Telegram, and app push later), with a map link |
| Fall detection | The badge's motion sensor detects impact then stillness, gives a 15 second "I'm OK" window, then alerts with the last location |
| Badge API | Location, battery, SOS, camera frames and the medicine schedule, with a per-badge key |
| Storage | SQLite in a Docker volume. Data survives restarts |

## Quick start

**You need:** [Docker Desktop](https://www.docker.com/products/docker-desktop/) and [Node.js](https://nodejs.org/) 18 or newer.

```bash
# 1. Secrets
cp .env.example .env
openssl rand -hex 32        # paste the output after JWT_SECRET= in .env

# 2. Backend, database and face service (first build downloads about 40 MB of face models)
docker compose up --build

# 3. Frontend, in a second terminal
cd frontend
npm install
npm run dev
```

Open <http://localhost:5173>. Sign in with the demo caregiver, or register your own:

```
caregiver@memoraai.demo
Memora@123
```

| Service | Address |
|---|---|
| Web app | <http://localhost:5173> |
| API | <http://localhost:4000/api/health> |
| Face service | <http://localhost:8000/health> (only reachable from your own computer) |

Stop with `Ctrl+C`, then `docker compose down`. Your data is kept. `docker compose down -v` deletes the database as well.

## How a caregiver uses it

![Caregiver workflow](docs/images/caregiver-workflow.svg)

1. **Create an account.** Enter your name, the patient's first name, and confirm you are allowed to see their data.
2. **Set up the safe zone.** In **Settings**, set the home location (or press *Use my current location*) and a radius. Generate a **device key** for the badge. The key is shown once.
3. **Add family and friends.** In **People**, add each person's name, how they are related ("son", "friend") and an optional note. Upload 3 to 5 clear photos of just that person. Each photo must contain exactly one clear face.
4. **Connect the patient screen.** In **Settings**, press *Show a code* and type the 6-digit code on the patient's phone or tablet at `/companion`.
5. **Monitor and respond.** Watch alerts, medicines and location. A pop-up appears when something new happens. Acknowledge or resolve each alert.

**Try it without hardware.** *Location > Demo controls* simulates the patient wandering out of the safe zone and pressing SOS. These readings go through the same server code as the real badge. *People > Test recognition* shows who the system thinks is in any photo, with a score per person.

## Face recognition

![How the badge recognizes a face](docs/images/face-recognition-flow.svg)

Two containers cooperate. The **face service** (Python and OpenCV) turns a photo into a 128-number fingerprint using the YuNet face detector and the SFace recognizer. It stores nothing. The **API** (Node) stores fingerprints with each photo in SQLite and does the matching.

- **Strict on purpose.** A wrong name is worse than no name for someone with Alzheimer's. A face counts as a match only if its score is at least `0.45` *and* it is clearly ahead of the next person (by `0.05`). Otherwise the badge says "I'm not sure who this is."
- **Spoken sentence.** For a match: "This is your son, Arjun. Visits every Sunday." The relationship and note come from the People page.
- **No flooding.** A known person is logged at most once every 10 minutes. Unknown faces raise at most one alert every 5 minutes.
- **If the face service is down,** photos are still saved. They show "Checking" and are verified automatically once the service is back.

**Tuning the threshold.** Use *Test recognition* with photos you have not uploaded. A different photo of the same person should score above the threshold. A different person should score well below it. If real matches fall short, lower `MATCH_THRESHOLD` in `.env` a little (OpenCV suggests 0.363 as a general-purpose value). If different people ever match, raise it. Then run `docker compose up -d`.

**Check the service:**

```bash
docker compose logs face                              # should end with "Uvicorn running on http://0.0.0.0:8000"
docker compose cp photo.jpg face:/tmp/photo.jpg
docker compose exec face python selftest.py /tmp/photo.jpg
```

## Alerts and monitoring

![What the server watches](docs/images/alerts-flow.svg)

All rules run on the **server**, not in the browser, so alerts are created even when the dashboard is closed.

| Alert | Rule |
|---|---|
| Left safe zone | One alert when the patient goes beyond the radius. They count as back inside a little before the edge, so GPS jitter doesn't repeat alerts |
| Low battery | One alert at 20% or below. Armed again once the battery recovers to 30% |
| SOS | Critical alert. Repeated presses within a minute are merged |
| Missed medicine | One alert per dose per day, 30 minutes after its time in the patient's time zone, if it isn't marked taken. Doses added after their time today are skipped |
| Unknown person | At most one alert every 5 minutes |
| Needs comfort | High priority if the patient says they are still worried after a calming exercise (at most once per 15 minutes). Medium if they ask three times within 30 minutes (at most once per hour) |

The dashboard refreshes every 4 seconds and shows a pop-up for new alerts. **Push, SMS and email notifications are not built yet**, so alerts are only seen while the dashboard is open.

## Patient screen (companion mode)

A simple dashboard for the patient at `/companion`. It uses large text, calm wording and no countdowns. From top to bottom it shows:

- **A greeting, the date and a large clock.** Helps them know when they are.
- **A message from the caregiver** (if one is set in *Daily plan*). It disappears by itself after 18 hours so an old message never confuses.
- **What is next.** One clear thing: a medicine that is due, otherwise what is happening now or next.
- **My day.** Meals, walks, visits and appointments in time order. Things that were more than an hour ago fade, and anything coming up in the next week is listed under "Coming up".
- **My medicines,** with an "I took it" button that can't record a dose twice.
- **Who is here,** the last person the badge recognized, with photo and note.
- **My people.** Photos, names and relationships of everyone the caregiver added, so they can see who is who at any time.
- **Take me home, Call (by the caregiver's name), I feel worried, I need help.**

- **Pairing.** The caregiver shows a 6-digit code in Settings. It works once and expires in 10 minutes. After entering it, the screen needs no login. The caregiver can disconnect any screen at any time.
- **Safe by design.** The screen shows no alerts, settings, location history or analytics. It can only confirm a medicine and ask for help. A dose already taken today cannot be confirmed again, so there is no double dose. Repeated help presses within a minute send one alert. Patient confirmations appear in the timeline as "confirmed by patient".
- **Caregiver control.** In Settings, choose which sections appear, and add a phone number for the "Call my caregiver" button. Switched-off sections are not sent to the screen at all.
- **On a phone or tablet.** On the same Wi-Fi, open `http://<your-computer-ip>:5173/companion`. The dev server listens on your network for this (`host: true` in `frontend/vite.config.js`). Use a trusted network.

## Calming assistance

![How calming assistance works](docs/images/calming-flow.svg)

If the patient feels worried or confused and no one is with them, they can press **I feel worried** on their screen. The screen says "You are safe", then guides **five slow breaths** (in for 4 seconds, out for 6) with a slowly growing circle and a soft spoken voice. Afterwards it asks how they feel and adapts:

- **Calmer:** it is logged and they are done.
- **About the same:** they can choose to breathe again, look at **people who care about them** (photos, names and notes from the People page), or do **gentle seated stretches** if the caregiver turned them on.
- **Still worried:** the caregiver gets a high-priority alert, and a "Call my caregiver" button appears. Three requests within 30 minutes also alert the caregiver.

The caregiver can also **offer a calming exercise remotely** from the Overview (the patient sees a gentle question and can say no), add **a personal message** that is shown and read at the end ("I love you. I'll be there soon."), and see recent sessions with how each ended.

**How it is designed, and why**

- **Scripted, not a chatbot.** Every word is fixed, reviewed wording that adapts to what the patient says. A free-form generated reply is unpredictable, and for someone with dementia that is a risk. It never says "calm down".
- **Distress is not detected automatically.** It starts from the patient's button, a caregiver offer, or a badge call to `POST /api/device/distress`, which returns a spoken breathing script for the badge's speaker. Reading emotion reliably from voice or face is not something this prototype claims to do.
- **Safe movement.** Stretches are seated only, off by default, and stop at any time. Turn them on only if the patient can move safely, and check with their doctor.
- **Works offline.** The exercise opens at once and runs in the browser. Reporting how they feel is best effort. Sound can be switched off.
- **A supportive tool, not treatment.** It does not replace a caregiver or medical care.

## Family alerts

Serious events (SOS, a possible fall, leaving the safe zone, still worried after calming exercises) are sent to family members even when the dashboard is closed. Each message names the patient, says what happened, and includes a **map link to the last known location**.

**Set up Telegram alerts (5 minutes)**
1. In Telegram, open **@BotFather**, send `/newbot`, and follow the steps. Copy the bot's **token** and **username**.
2. Put them in `.env`: `TELEGRAM_BOT_TOKEN=...` and `TELEGRAM_BOT_USERNAME=...`
3. Run `docker compose up -d`.
4. In the dashboard open **Settings > Family alerts > Get a link to share**. A family member opens the link in Telegram and presses **Start**. Up to 5 people can connect, and you can remove anyone. **Send a test alert** checks it works.

By default only **high** and **critical** alerts are sent. Set `NOTIFY_MIN_SEVERITY=medium` in `.env` to include missed medicines and unknown faces. A person who blocks the bot is removed automatically, and a Telegram outage never stops the alert from being created.

## Fall detection

The badge uses a **MPU6050** motion sensor and a simple threshold method:
1. **Free-fall:** acceleration drops below 0.45 g for about 60 ms.
2. **Impact:** within 1 second it spikes above 2.6 g.
3. **Stillness:** for the next 2.5 seconds the reading stays near 1 g (at least 80% of the time). If the person keeps moving, it is ignored.
4. **"I'm OK" window:** the LED blinks fast for 15 seconds. A short button press cancels. Holding the button for 2 seconds sends SOS at once.
5. If nobody cancels, the badge calls `POST /api/device/fall` and the server raises a **critical** alert and messages family with the map link.

Limits to state honestly in a report: thresholds depend on where the badge is worn and need tuning; sitting down hard can cause false alarms; GPS is weak indoors, so the location is the last known fix. To evaluate it, record test falls and everyday movements and report how many were detected and how many false alarms occurred.

## Badge firmware

`firmware/badge/badge.ino` is the Arduino sketch for the ESP32-CAM: face recognition, the SOS button, and fall detection. Edit the four lines marked `EDIT`, choose the board **AI Thinker ESP32-CAM**, and upload. Wiring (the motion sensor is optional):

| Part | Connection |
|---|---|
| SOS button | IO13 and GND |
| LED | IO2, through a 220 ohm resistor, to GND |
| MPU6050 | 3V3, GND, SDA to IO15, SCL to IO14 |

## Mobile app support

The API accepts mobile logins for a React Native app. Send the header `X-Client: mobile` to `/api/auth/login` or `/api/auth/register` and the response includes a `token` (valid 30 days). Then call any endpoint with `Authorization: Bearer <token>`. The patient screen works the same way: `POST /api/companion/pair` with `X-Client: mobile` returns a token to send as `X-Companion-Token`. The website keeps using its secure cookie and never receives the token in the response body. Phones register for push alerts with `POST /api/push/register` (`{ "token": "ExponentPushToken[...]", "platform": "android" }`). A phone can also report a fall with `POST /api/companion/fall`.

## Badge API

The badge sends requests to `http://<computer-ip>:4000/api/device/...` with the header `X-Device-Key: <key from Settings>`. Limit: 120 requests per minute per key.

| Request | Body | What it does |
|---|---|---|
| `POST /api/device/telemetry` | JSON `{ "lat", "lng", "battery" }` | Saves the position, checks the safe zone, records the battery |
| `POST /api/device/sos` | none | Raises a critical SOS alert |
| `POST /api/device/fall` | JSON `{ "lat", "lng", "impactG" }` (all optional) | A fall was detected and not cancelled. Critical alert with the last known location. Repeats within 2 minutes are ignored |
| `POST /api/device/recognize` | raw JPEG or PNG bytes | Identifies the largest face. Returns `{ status, speech, person, score, logged }` |
| `POST /api/device/face` | JSON `{ "recognized", "name", "relationship" }` | Logs a face the badge identified itself, or alerts on an unknown one |
| `GET /api/device/schedule` | none | The medicine schedule and today's plan (`routines`), so the badge can speak reminders |
| `POST /api/device/distress` | none | The badge heard distress. Starts a calming session and returns a spoken breathing `script` (steps of `say` and `pauseMs`) |

```bash
KEY=mk_your_key_here

curl -X POST http://localhost:4000/api/device/telemetry \
  -H "X-Device-Key: $KEY" -H "Content-Type: application/json" \
  -d '{"lat": 18.5204, "lng": 73.8567, "battery": 80}'

curl -X POST http://localhost:4000/api/device/sos -H "X-Device-Key: $KEY"

curl -X POST http://localhost:4000/api/device/recognize \
  -H "X-Device-Key: $KEY" -H "Content-Type: image/jpeg" --data-binary @frame.jpg

curl http://localhost:4000/api/device/schedule -H "X-Device-Key: $KEY"
```

The default home location is a placeholder in Pune. Set the real one in Settings first, or the safe-zone check will compare against the wrong place.



## Configuration

Set in `.env` (copy from `.env.example`). Docker Compose reads it automatically.

| Variable | Default | Meaning |
|---|---|---|
| `JWT_SECRET` | none, required | Signs login sessions. Use a long random value (`openssl rand -hex 32`). The API refuses to start without it |
| `SEED_DEMO` | `true` | Creates the demo caregiver and starter data on first start. Set `false` for a real deployment |
| `MATCH_THRESHOLD` | `0.45` | Face similarity needed for a match. Higher is stricter |

Also set in `docker-compose.yml`: `COOKIE_SECURE` (set to `"true"` once the site is served over HTTPS) and `FACE_URL`.

## Database

SQLite lives in the Docker volume `memoraai-data` (file `/data/memoraai.db` in the `api` container). Tables are created and upgraded automatically on start.

| Table | Holds |
|---|---|
| `users` | Caregiver accounts and the patient's name. Password hashes only |
| `settings` | Home location, radius, time zone, patient-screen and calming options, alert state |
| `devices` | The badge: hash of its key, last seen, battery |
| `routines` | The daily plan: meals, walks, visits and appointments (every day, or one date) |
| `medicines`, `medicine_logs`, `medicine_alerts` | Schedule, each dose marked taken (by caregiver or patient), one missed-dose alert per day |
| `alerts` | All alerts with severity and status |
| `locations` | GPS history (latest 2000 points per caregiver) |
| `activity` | The dashboard timeline |
| `people`, `person_photos` | Family and friends, and up to 5 photos each with a face fingerprint |
| `telegram_links`, `telegram_chats`, `push_tokens` | Family alert connections: one-time Telegram link codes, connected family chats, and registered phones |
| `calm_sessions` | Each calming exercise: who started it, when, and how the patient felt afterwards |
| `recognitions` | Every face the badge recognized or didn't, with score and time |
| `companion_sessions`, `pair_codes` | Paired patient screens (hashed tokens) and short-lived pairing codes |

**Back up** (copies the whole data folder, including write-ahead files):

```bash
docker compose stop api
docker compose cp api:/data ./backup-data
docker compose start api
```

## Security

- Passwords: bcrypt. Sessions: signed token in an `httpOnly` cookie. Login and registration are rate limited.
- Each caregiver can only read and change their own data. This is checked on every request.
- Badge keys, patient-screen tokens and pairing codes are stored only as hashes. The badge key is shown once.
- The patient screen has its own limited session. It can never read alerts, settings or location history.
- Photos are checked by their actual file contents, not their extension. GIF and SVG files are refused.
- The face service is not exposed to the network. It listens on `127.0.0.1` for debugging only.
- Responses carry security headers (`helmet`).

**Before using it for real:** serve everything over HTTPS and set `COOKIE_SECURE` to `"true"`, set `SEED_DEMO=false`, use a strong `JWT_SECRET`, and back up the volume.

## Google Maps

The Overview and Location pages show a real Google map: the safe zone as a circle, home, the patient's position and their trail. Without a key the app shows a simple built-in map, so nothing breaks.

1. In Google Cloud, turn on billing, enable **Maps JavaScript API**, and create an API key. Restrict it to **Websites** (`http://localhost:5173/*`, plus `http://<your-computer-ip>:5173/*` if you use a phone) and to the **Maps JavaScript API**.
2. Copy `frontend/.env.example` to `frontend/.env` and paste the key after `VITE_GOOGLE_MAPS_API_KEY=`.
3. Restart `npm run dev`. Vite only reads `.env` when it starts.

If Google rejects the key, the page falls back to the simple map and says why. The key is visible in the browser, which is normal for Maps, so restrict it as above and never commit `.env`.

## Development tips

**No rebuild after every change.** Backend and face-service code changes are copied into the running containers, which restart automatically:

```bash
docker compose -f docker-compose.yml -f docker-compose.watch.yml watch
```

This needs Docker Compose 2.22 or newer (`docker compose version`). Changes to `server/package.json` or `face/requirements.txt` trigger a rebuild. Without watch mode, run `docker compose up --build` after backend changes.

## Troubleshooting

| Symptom | Likely cause and fix |
|---|---|
| "Not found." on the dashboard or People page | The running API container is older than your code. Run `docker compose down`, then `docker compose up --build`. Check with `curl -i http://localhost:4000/api/people`: `401` means the new API is running, `404` means it isn't |
| "Couldn't load the dashboard" or "Can't reach the server" | The backend isn't running. Start it with `docker compose up` and check `docker compose ps` |
| `docker compose up` says `JWT_SECRET` is not set | You haven't created `.env`. Run `cp .env.example .env` and set the secret |
| Face image fails to build (model download) | Check your internet connection and retry. You can run the rest without it: `docker compose up --build api` |
| Photos stay on "Checking…" | The face service isn't running. See `docker compose logs face` |
| "The face is too small" or "No face found" | Use a closer, front-facing photo with only that person in it |
| A real person scores below the threshold | Add more photos (3 to 5, different angles and light). Then, if needed, lower `MATCH_THRESHOLD` slightly |
| The patient screen won't open on a phone | The phone must be on the same Wi-Fi. Use your computer's IP address (not `localhost`) and allow the connection in your firewall |
| Blank page and "Failed to load module script ... MIME type text/html" | The frontend server is running in the wrong folder, or an old one is still using port 5173. Stop it (`lsof -ti :5173 \| xargs kill`), then run `npm run dev` from inside `frontend/` and open the exact address it prints |
| Port 4000, 5173 or 8000 already in use | Stop the other program using it, or change the port mapping in `docker-compose.yml`. The frontend now refuses to start on another port, so you always know which one you are using |

## Known limits and roadmap

**Done:** accounts, dashboard, safe zone and alerts on the server, medicines, family and friends with face recognition, patient screen, calming assistance, Google Maps, badge API.



**Good to know:** the face service needs about 40 MB of model files, downloaded when the image is built. Face matching quality depends on photo quality, so add several clear photos per person.

---

*MemoraAI: AI-Driven Cognitive Assistance System for Alzheimer's Patients. Group ECE-13, Modern College of Engineering, Pune.*
