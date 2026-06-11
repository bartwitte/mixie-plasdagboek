# Mixie Plasdagboek

Akoestisch plasdagboek (prototype) voor de nachtgrip-site, naar het idee van
Bladderly/proudP: de telefoon luistert tijdens het plassen en leidt uit het
geluid het tijdstip, de duur, het volume en het flowpatroon af.

## Hoe het meet

1. **Opname** — de microfoon neemt op (Web Audio API). Ruisonderdrukking en
   echo-cancelling staan bewust uit; die zouden het straalgeluid wegfilteren.
2. **Banddoorlaat** — alleen de geluidsenergie tussen 300 en 5000 Hz telt mee
   (daar zit het geluid van de straal in het water).
3. **Baseline** — de achtergrondruis (20e percentiel van de opname) wordt
   afgetrokken; wat overblijft is de flow-proxy.
4. **Flowcurve** — na smoothing ontstaat de flowcurve; daaruit volgen Q-max,
   Q-gemiddeld, plastijd, flowtijd en onderbrekingen.
5. **Volume** — de integraal van de flow × kalibratiefactor. Kalibreren: plas
   één keer in een maatbeker tijdens een meting en vul op het resultaatscherm
   het afgelezen aantal ml in (🧪-veld); alle eerdere en toekomstige metingen
   worden dan herberekend. Instellingen → "Start kalibratiemeting" leidt je
   er stap voor stap doorheen.
6. **Flowpatroon** — heuristische classificatie: klokvormig (normaal),
   plateau (afgevlakt), fluctuerend, onderbroken of intermitterend.

## Functies

- 🎙️ Geluidsmeting met live-weergave, autostop na 6 s stilte
- 📔 Dagboek met dag/nacht-markering (🌙 = 22:00–08:00), mini-flowcurves,
  urgentie-vinkje en opmerkingen
- ✍️ Handmatige invoer voor plassen zonder meting (bv. onderweg)
- 📊 7-daags overzicht: frequentie/dag, nachtplassen/nacht, gemiddeld volume
- 📤 CSV-export (puntkomma-gescheiden, opent direct in Excel)
- 🧪 Demo-metingen (Instellingen) om de app zonder microfoon te proberen
- Alle data blijft lokaal op het toestel (localStorage); er wordt geen audio
  opgeslagen of verstuurd

## Gebruik / hosting

Statische site, geen build of backend nodig. Lokaal testen:

```sh
python3 -m http.server 4173 --directory Mixie-Plasdagboek
```

**Let op:** microfoontoegang werkt alleen via `https://` (of `localhost`).
Voor gebruik op de telefoon dus hosten op een https-domein, bv. als
subpagina van de nachtgrip-site. Dankzij het webmanifest is hij daar via
"Zet op beginscherm" als app te installeren.

## Status & disclaimer

Prototype. Bladderly heeft zijn algoritme klinisch gevalideerd tegen
uroflowmetrie; dit prototype gebruikt hetzelfde meetprincipe maar is **niet
gevalideerd** en is geen medisch hulpmiddel in de zin van de MDR. Voor
publicatie met medische claims is validatie (en waarschijnlijk CE-markering
klasse IIa) nodig.
