# field-sync

An app for people who work where there is no signal. It opens, reads and saves without internet, sends everything when the connection comes back, and when two people changed the same thing it asks one of them instead of losing either version. TypeScript throughout: a React app that installs on a phone, and a Node.js server with SQLite.

It grew out of an assignment at KCA University on what makes offline-first mobile apps hard: synchronisation, conflicts between users, poor networks, the safety of data on the device, and telling people what is going on. This is an attempt to get all five right in one small app for planning and recording field visits. The visits in the demo are made up.

## Try it

You need Node.js 22.13 or later.

```bash
npm install
npm run demo
```

Open http://localhost:3000 and sign in as `amina@example.com` with `demo-password`. Stop the server, reload the page, unlock it, and carry on working. Then start the server again and watch your changes go.

To see a conflict, sign in as `brian@example.com` in a private window. Stop the server, change the notes of one visit in both windows, and start it again.

`npm run demo` keeps its visits in `data/demo.sqlite3`. For real use:

```bash
npm run build
PASSWORD=... npm run add-user -- you@example.com Your Name
npm start
```

A browser only installs the app and lets it work offline on `localhost` or over HTTPS, so put it behind a web server that has a certificate.

## The five hard parts

### 1. Synchronisation

Each device keeps a copy of the visits and a list of changes on their way. What you see is the copy with your changes on top. A sync sends the changes, takes in the answers, and fetches everything with a higher number than the last one it saw. The server gives every change the next number, so no clock is ever compared. Phones have the wrong time surprisingly often.

### 2. Conflicts

Every field remembers the number of its last change, and every change says which number it was looking at.

| What happened | What the server does |
| --- | --- |
| You changed the notes, Amina the status | Both go in, and nobody is asked |
| You both changed the notes | Hers is in already. The rest of your change goes in, and you see both versions and choose, or keep both |
| You both wrote the same | Nothing to decide |
| She deleted the visit you were changing | You choose: bring it back with your changes, or let it go |
| You deleted a visit that she had just changed | You see what is new, and choose again |

Whatever gets replaced is kept in a `history` table on the server.

### 3. Poor networks

- **The answer gets lost:** the device can't tell whether its change arrived, so it sends it again. Each change has an id, and the server carries it out once and repeats its first answer.
- **Typing goes on during a sync:** a change that has left is never edited. New typing becomes a second change, which is told what became of the first.
- **The phone dies halfway:** an answer is taken in as one transaction, so either all of it is on the device or none.
- **The server is down:** the wait doubles after each failure, up to five minutes, with some chance in it so that a whole team doesn't come back in the same second. When the device comes back online, it starts again from two seconds.

### 4. Data on the device

Everything is encrypted with AES-256-GCM before it is stored. The key is random, and is itself locked with a key made from your password with 600,000 rounds of PBKDF2. Reloading or ten quiet minutes locks the app, and the password opens it again without internet. A lost phone gives away the owner's email address and how many visits there are.

Signing out removes everything, and says so first if something has not been sent.

### 5. Telling people

One line at the top always says how things stand: everything is sent, being sent, or saved on this device until there is a connection. Each visit that hasn't been sent says so, and the ones that need a decision come first.

## Tests

```bash
npm test
npm run build && npm run e2e
```

The test I trust most runs 150 times with different random numbers. Four devices make changes for a while, a quarter of requests never arrive, a quarter of answers get lost, and apps are closed at bad moments. Then everyone comes online and settles what there is to settle. All four must end up with the same visits, and every word anybody wrote must be in a visit, in the history, or have been let go by someone who had it in front of them.

The browser tests take Chrome offline, reload the page, make a visit, and bring it back. They also check that nothing readable is left on the disk.

## Not covered

- **Photos.** They need uploads that can resume, which is a project of its own.
- **Teams.** Everyone who can sign in sees and can change every visit.
- **A forgotten or changed password.** The device keeps the old one until you sign out there, and changes that were not sent can't be recovered without it. That is the price of the encryption.
- **Typing in the same paragraph at once.** The notes are one field, so two people who both changed them have to choose or keep both.
