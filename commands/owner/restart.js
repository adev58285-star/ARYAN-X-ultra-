module.exports = {
  name: 'restart',
  aliases: ['reboot'],
  category: 'owner',
  description: 'Restart the bot.',
  ownerOnly: true,

  async execute(sock, msg, args, { reply }) {
    await reply('🔄 Restarting safely...');

    setTimeout(async () => {
      try {
        if (typeof global.__ARYAN_SHUTDOWN === 'function') {
          await global.__ARYAN_SHUTDOWN();
        }
      } catch (error) {
        console.error('[RESTART] Graceful shutdown failed:', error.message);
      } finally {
        process.exit(0);
      }
    }, 1500);
  }
};
