# Weihnachtsfeier · Songduell

Auf GitHub Pages läuft das Songduell an einem gemeinsamen Gerät. Die Moderation legt 6–10 Gruppen an und wählt die jeweils aktive Gruppe. Pro Gruppe gibt es nach der Produktion eine Stimme für den Song einer anderen Gruppe. Die Moderation gibt die Abstimmung frei und zeigt das Ergebnis an. Ein Gleichstand wird als geteilter erster Platz angezeigt.

Mit **Prompt für ChatGPT** wird aus Idee und Genre ein kopierfertiger Auftrag. Den fertigen Songtext einsetzen, in Suno **Create → Custom** öffnen und die Felder **Lyrics** und **Styles** befüllen. Den Suno-Freigabelink danach beim Song einreichen.

## Runde auf mehreren Geräten

Der integrierte Spielserver läuft ab Node.js 24 ohne zusätzliche Pakete:

```text
node weihnachtsfeier/server.mjs
```

Auf dem Moderationsgerät die im Terminal angezeigte WLAN-Adresse öffnen, wenn die Gruppe im selben WLAN mitspielt. Den angezeigten Moderationscode verwenden, je einen Gruppenlink weitergeben und den Beamerlink für die gemeinsame Ansicht öffnen. Für lokale Einzeltests genügt die Adresse mit `localhost`.

Bei einem dauerhaft erreichbaren HTTPS-Server kann die GitHub-Seite über `?server=https%3A%2F%2Fspielserver.example.org` mit ihm verbunden werden. Der Server erwartet eine einzelne laufende Instanz und einen dauerhaften Datenträger. `SONGDUELL_DB` kann auf den gewünschten SQLite-Pfad zeigen. `HOST_CODE` in den Server-Einstellungen mit mindestens 16 Zeichen setzen. `PORT` wird bei Online-Hosting meist vom Anbieter vorgegeben.

Für KI-Songtexte direkt in der Werkstatt zusätzlich `OPENAI_API_KEY` in den Server-Einstellungen hinterlegen. Optional kann `OPENAI_MODEL` gesetzt werden. Der Schlüssel liegt ausschließlich auf dem Server. Es sind bis zu fünf erfolgreiche Entwürfe pro Gruppe möglich. Ohne Schlüssel funktioniert der kopierfertige ChatGPT-Prompt.
