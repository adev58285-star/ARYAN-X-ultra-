/**
 * GetSession Command - Owner only
 * Displays a masked status for either supported session format.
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
      const sessionId = sessionServer.getConfiguredSession();
      const format = sessionServer.getSessionFormat(sessionId);

      if (format === 'invalid') {
        return extra.reply(
          '❌ *No valid SESSION_ID configured.*\n\n' +
          `New format: ARYAN-X:~HANDLE\n` +
          `Legacy format: Aryan-x:~BASE64_DATA\n\n` +
          `New sessions can be created at ${sessionServer.getServerUrl()}/pair`
        );
      }

      const redacted = format === 'new'
        ? `${sessionId.slice(0, 9)}…${sessionId.slice(-3)}`
        : `Aryan-x:~${sessionServer.sha256Hex(sessionServer.getLegacyPayload(sessionId)).slice(0, 8)}…`;

      const status = sessionServer.getStatus();
      let serverLine = '';

      if (format === 'new') {
        try {
          const res = await fetch(`${sessionServer.getServerUrl()}/health`, {
            signal: AbortSignal.timeout(5000),
          });
          serverLine = res.ok
            ? '\n📡 Session Server: reachable'
            : `\n📡 Session Server: HTTP ${res.status}`;
        } catch (error) {
          serverLine = `\n📡 Session Server: unavailable (${error.message})`;
        }
      } else {
        serverLine = '\n📡 Session Server: not used (legacy local Base64)';
      }

      return extra.reply(
        `╭━━『 *Session Status* 』━━╮\n\n` +
        `🔑 Format: *${format === 'new' ? 'New remote handle' : 'Legacy Base64'}*\n` +
        `🪪 Session: \`${redacted}\`\n` +
        `📡 Local status: ${status.authenticated ? 'loaded' : 'configured'}` +
        `${serverLine}\n\n` +
        `SESSION_ID is read from your environment. The full value is never displayed.\n` +
        `╰━━━━━━━━━━━━━━━━━━━━━━╯`
      );
    } catch (error) {
      console.log('GetSession command error:', error.message);
      await extra.reply(`❌ Failed to read session status: ${error.message}`);
    }
  }
};
