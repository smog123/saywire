# Saywire

**Send money home by saying so.** Tell a chat assistant "Send 20 dollars to Mum for medicine", approve with your fingerprint, and share a link. Mum opens it and collects. She needs no app, no account and no idea what a blockchain is.

Built on Stellar for Stellar Hacks: Full Orbit. It runs on **testnet with test dollars**, and the final cash pickup is simulated.

## What makes it different

- **The assistant can't spend your money.** Each sender has a smart wallet contract controlled only by their passkey. The contract checks the fingerprint approval itself, on-chain. If the assistant mishears you, or its server is hacked, it holds no key to your wallet.
- **The recipient needs nothing.** Money waits in an escrow contract and is unlocked by a secret in the link. The app pays every network fee.
- **Voice is a request, never an approval.** Voices can be cloned and speech can be misheard, so every transfer still needs the sender's passkey.
- **Nothing gets lost.** Uncollected money returns to the sender after 7 days.

## Try it

You need Node 24 or newer, and a browser with passkeys (Chrome or Safari).

```sh
git clone https://github.com/smog123/saywire && cd saywire
npm install
npm run setup   # creates testnet accounts, a test dollar and the contracts
npm start       # open http://localhost:3000
```

Type "Send 20 dollars to Mum for medicine", or press **Speak** and say it, then follow the links.

The first time you speak, your browser downloads a speech model of about 80 MB. Recordings are turned into text inside the browser and never uploaded. If you turn on Claude, it receives the text of each request, never the recording.

Optional settings are described in [`.env.example`](.env.example). Without Claude, built-in rules understand plain English requests.

### Put it online for free

[`render.yaml`](render.yaml) runs the app on [Render](https://render.com), with data in [Neon](https://neon.com) Postgres. Both have free plans.

1. Create a Neon project and copy its connection string.
2. Run `npm run setup -- .env.render` to create separate testnet accounts for the hosted app. Put the three public values it saves into your copy of `render.yaml`.
3. In Render, choose **New → Blueprint**, pick your repository, and enter `DATABASE_URL`, `RELAYER_SECRET` and `ISSUER_SECRET`.

Render's free plan sleeps after 15 minutes without visitors, and the next visit takes about a minute to wake it. Expired transfers are refunded hourly while it's awake.

### Chat on Telegram or WhatsApp

Phones need an https address, because passkeys don't work without one. Render provides one. Anywhere else, set `PUBLIC_URL` before anyone creates a wallet: **wallets are tied to that domain**.

- **Telegram:** create a bot with @BotFather and set `TELEGRAM_BOT_TOKEN`. Use a separate bot for local development, because only one running copy can receive a bot's messages.
- **WhatsApp:** set `TWILIO_ACCOUNT_SID` and `TWILIO_AUTH_TOKEN`. In Twilio's WhatsApp sandbox settings, set "When a message comes in" to your address followed by `/webhooks/whatsapp`.

Voice notes sent in these apps are transcribed on the server, which needs about 1 GB of memory. The Render setup turns that off with `SERVER_VOICE=0`; people can speak in the web chat instead.

## How it works

```mermaid
sequenceDiagram
    actor Sender
    participant App as Saywire
    participant Wallet as Passkey wallet contract
    participant Escrow as Escrow contract
    actor Mum
    Sender->>App: "Send 20 dollars to Mum"
    App->>Sender: Details and approval link
    Note over Sender: Browser creates a one-time claim secret
    Sender->>App: Fingerprint approval of this exact transfer
    App->>Escrow: send(amount, claim key, expiry)
    Escrow->>Wallet: Is this approved?
    Wallet->>Wallet: Verify passkey signature
    Wallet->>Escrow: Yes, take $20
    Sender->>Mum: Private claim link
    Note over Mum: Browser signs with the claim secret
    Mum->>App: Claim signature
    App->>Escrow: claim(transfer, destination, signature)
    Escrow->>App: $20 to the cash-out partner
    App->>Mum: Pickup code
```

| Part | Where |
|---|---|
| Escrow contract | [`contracts/escrow`](contracts/escrow/src/lib.rs) |
| Passkey wallet contract | [`contracts/wallet`](contracts/wallet/src/lib.rs) |
| Conversation and transfer logic | [`src/app.ts`](src/app.ts) |
| Understanding requests | [`src/parse.ts`](src/parse.ts) |
| Voice in the browser | [`web/speech-worker.js`](web/speech-worker.js) |
| Voice notes from chat apps | [`src/voice.ts`](src/voice.ts) |
| Stellar transactions | [`src/stellar.ts`](src/stellar.ts) |
| Telegram and WhatsApp | [`src/telegram.ts`](src/telegram.ts), [`src/whatsapp.ts`](src/whatsapp.ts) |
| Setup, approval and claim pages | [`public/`](public) |

## Security

What the contracts enforce:

- A passkey approval covers one exact transfer. Changing the amount or claim key breaks it.
- Approvals made on other websites, or without a fingerprint, face or PIN, are refused.
- A claim signature names its destination, so copying one can't redirect the money.
- A transfer can be claimed or refunded once, never both.

What you still have to trust:

- **The claim link works like cash.** Whoever opens it first can collect the money.
- **The web page.** Your passkey signs whatever transfer the page asks for, so a hacked server could show one amount and request another.
- **The cash-out partner.** Claimed money goes to an account run by the app, which would pay out the cash.
- **One passkey, no recovery.** Losing it means losing the wallet. A real product would need recovery.

The contracts have not been audited. Don't use this with real money.

## Tests

```sh
npm test                 # app logic
npm run test:contracts   # contracts (needs Rust)
npm run test:testnet     # full money flow on testnet, including attacks
npm run test:browser     # real browser and virtual fingerprint (start the app first)
```

## License

[MIT](LICENSE)
