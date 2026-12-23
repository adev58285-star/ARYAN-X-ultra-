/**
 * GetSession Command - Owner only
 * Shows the Session ID status. Raw session export was RETIRED — the
 * Base64 Session IDs (prefixless or Aryan:~) are the official mechanism;
 * legacy ARYAN-X:~ handles still work.
 */

const sessionServer = require('../../utils/aryanDb/sessionServer');

module.exports = {
  name: 'getsession',
  aliases: ['sessionid', 'mysession', 'session'],
  category: 'owner',
  description: 'Show your Session ID status',
  usage: '.getsession',
  ownerOnly: true,
  adminOnly: false,
  groupOnly: false,
  botAdminOnly: false,

  async execute(sock, msg, args, extra) {
    try {
      // The Session ID already lives in the bot's environment; never print
      // the raw value. Show a masked form plus a server reachability check.
      if (sessionServer.isTokenModeActive()) {
        const sessionId = sessionServer.getConfiguredToken();
        const redacted = sessionServer.isBase64SessionId(sessionId) ? 'base64 session (redacted)' : sessionId.slice(0, 8) + '…' + sessionId.slice(-4);
        const fingerprint = sessionServer.fingerprintSessionId(sessionId).slice(0, 8);
        const status = sessionServer.getStatus();

        const serverLine = sessionServer.isBase64SessionId(sessionId) ? '\n📡 Source: local base64 (SQLite)' : '';

        return extra.reply(
          `╭━━『 *Session ID (active)* 』━━╮\n\n` +
          `🔑 Session ID: \`${redacted}\`\n` +
          `🔖 Fingerprint: \`${fingerprint}\`\n` +
          (sessionServer.isBase64SessionId(sessionId) ? '' : `🔗 Server: ${sessionServer.getServerUrl()}\n`) +
          `📡 Status: ${status.authenticated ? 'loaded (active)' : 'configured'}` +
          `${serverLine}\n\n` +
          `📋 The full Session ID is in your bot's environment\n` +
          `(SESSION_ID).\n\n` +
          `⚠️ Lost it or suspect a leak? Re-pair at\n` +
          `${sessionServer.getServerUrl()}/pair and set the fresh Session ID.\n` +
          `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━╯`
        );
      }

      // ── No Session ID configured ─────────────────────────────────────────
      return extra.reply(
        '❌ *No Session ID configured.*\n\n' +
        `1️⃣ Pair at ${sessionServer.getServerUrl()}/pair\n` +
        '2️⃣ Copy your base64 Session ID (prefixless or Aryan:~<base64>)\n' +
        "3️⃣ Set it as SESSION_ID in this bot's .env\n" +
        '4️⃣ Restart the bot'
      );
    } catch (error) {
      console.log('GetSession command error:', error.message);
      await extra.reply(`❌ Failed to read session status: ${error.message}`);
    }
  }
};
