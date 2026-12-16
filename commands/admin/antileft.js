/**
 * AntiLeft Command (v3)
 * Immediately re-adds members who leave a WhatsApp group when enabled
 * Usage: .antileft on | off | status
 */

const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', '..', 'database');
const STORE_FILE = path.join(DATA_DIR, 'antileft-settings.json');

let memoryStore = {};
let jidHelper = null;
try {
  jidHelper = require('../../utils/jidHelper');
} catch (_) {
  jidHelper = null;
}

function loadStore() {
  try {
    if (fs.existsSync(STORE_FILE)) {
      const raw = fs.readFileSync(STORE_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        memoryStore = parsed;
        return memoryStore;
      }
    }
  } catch (_) {}
  return memoryStore;
}

function saveStore(data) {
  memoryStore = data;
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(STORE_FILE, JSON.stringify(data, null, 2), 'utf8');
  } catch (_) {}
}

function isAntiLeftEnabled(groupJid) {
  if (!groupJid) return false;
  const store = loadStore();
  return Boolean(store[groupJid]?.enabled);
}

function setAntiLeftEnabled(groupJid, enabled) {
  if (!groupJid) return;
  const store = loadStore();
  store[groupJid] = {
    ...(store[groupJid] || {}),
    enabled: Boolean(enabled),
    updatedAt: new Date().toISOString()
  };
  saveStore(store);
}

function extractRawJid(participant) {
  if (!participant) return null;
  if (typeof participant === 'string') return participant;
  if (typeof participant === 'object') {
    return (
      participant.phoneNumber ||
      participant.pn ||
      participant.jid ||
      participant.id ||
      participant.participant ||
      null
    );
  }
  return null;
}

function buildCandidateJids(participantObj) {
  const candidates = [];
  const addUnique = (val) => {
    if (!val || typeof val !== 'string') return;
    const trimmed = val.split(':')[0].trim();
    if (!trimmed) return;
    const normalized = trimmed.endsWith('@c.us')
      ? trimmed.replace('@c.us', '@s.whatsapp.net')
      : trimmed;
    if (!candidates.includes(normalized)) {
      candidates.push(normalized);
    }
  };

  if (typeof participantObj === 'object' && participantObj !== null) {
    addUnique(participantObj.phoneNumber);
    addUnique(participantObj.pn);
    addUnique(participantObj.jid);
    addUnique(participantObj.id);
    addUnique(participantObj.participant);
  } else {
    addUnique(participantObj);
  }

  const raw = extractRawJid(participantObj);
  if (raw && typeof raw === 'string') {
    const clean = raw.split(':')[0].trim();
    if (clean.endsWith('@lid') || clean.endsWith('@hosted.lid')) {
      if (jidHelper && typeof jidHelper.normalizeJidWithLid === 'function') {
        try {
          const mapped = jidHelper.normalizeJidWithLid(clean);
          addUnique(mapped);
        } catch (_) {}
      }
      if (jidHelper && typeof jidHelper.getLidMappingValue === 'function') {
        try {
          const pnUser = jidHelper.getLidMappingValue(clean, 'lidToPn');
          if (pnUser) {
            const digits = String(pnUser).replace(/[^0-9]/g, '');
            if (digits) addUnique(`${digits}@s.whatsapp.net`);
          }
        } catch (_) {}
      }
    } else if (!clean.includes('@')) {
      const digits = clean.replace(/[^0-9]/g, '');
      if (digits) addUnique(`${digits}@s.whatsapp.net`);
    }
  }

  return candidates;
}

async function handleParticipantLeave(sock, groupId, participantObj, actorJid) {
  try {
    if (!groupId || !groupId.endsWith('@g.us')) return;
    if (!isAntiLeftEnabled(groupId)) return;

    const candidates = buildCandidateJids(participantObj);
    if (!candidates.length) {
      console.log('[AntiLeft] No candidate JID extracted from participant:', participantObj);
      return;
    }

    const phoneJid = candidates.find((j) => j.endsWith('@s.whatsapp.net')) || null;
    const primaryTarget = phoneJid || candidates[0];
    const targetUser = primaryTarget.split('@')[0];

    const botPhone = sock?.user?.id ? String(sock.user.id).split(':')[0].split('@')[0] : '';
    const botLid = sock?.user?.lid ? String(sock.user.lid).split(':')[0].split('@')[0] : '';

    // Do not act if the bot itself left
    if ((botPhone && targetUser === botPhone) || (botLid && targetUser === botLid)) {
      return;
    }

    // Do not fight an explicit admin removal
    const actorUser = actorJid ? String(actorJid).split(':')[0].split('@')[0] : '';
    const isAdminKick = Boolean(
      actorUser &&
      actorUser !== targetUser &&
      actorUser !== botPhone &&
      actorUser !== botLid &&
      !candidates.some((c) => c.split('@')[0] === actorUser)
    );
    if (isAdminKick) {
      console.log('[AntiLeft] Member removed by admin (' + actorUser + '), skipping re-add.');
      return;
    }

    let finalStatus = '';
    let addedOk = false;

    for (const jidToAdd of candidates) {
      try {
        console.log(`[AntiLeft] Trying groupParticipantsUpdate ADD for ${jidToAdd} in ${groupId}`);
        const res = await sock.groupParticipantsUpdate(groupId, [jidToAdd], 'add');
        const item = Array.isArray(res) && res[0] ? res[0] : {};
        const status = String(item.status || '');
        finalStatus = status;
        if (status === '200' || status === '') {
          addedOk = true;
          break;
        }
      } catch (addErr) {
        finalStatus = addErr?.message || 'error';
        console.warn(`[AntiLeft] Failed adding ${jidToAdd}:`, finalStatus);
      }
    }

    const mentionTarget = phoneJid || primaryTarget;
    const displayNum = mentionTarget.split('@')[0];

    if (addedOk) {
      await sock.sendMessage(groupId, {
        text: `🛡️ *Anti-Left:* @${displayNum} alijaribu kuondoka kwenye group na amerudishwa kiotomatiki.`,
        mentions: [mentionTarget]
      }).catch(() => {});
    } else if (String(finalStatus).includes('403')) {
      await sock.sendMessage(groupId, {
        text: `⚠️ *Anti-Left:* @${displayNum} ameondoka, lakini mipangilio yake ya faragha ya WhatsApp imezuia bot kumrudisha moja kwa moja (403).`,
        mentions: [mentionTarget]
      }).catch(() => {});
    } else {
      await sock.sendMessage(groupId, {
        text: `⚠️ *Anti-Left:* @${displayNum} ameondoka kwenye group (status: ${finalStatus || 'unknown'}). Hakikisha bot ni *Admin* na ina ruhusa ya kuongeza wanachama.`,
        mentions: [mentionTarget]
      }).catch(() => {});
    }
  } catch (err) {
    console.error('[AntiLeft] handleParticipantLeave error:', err?.message || err);
  }
}

module.exports = {
  name: 'antileft',
  aliases: ['noleave', 'blockleave'],
  category: 'admin',
  description: 'Automatically re-adds members who leave the group',
  usage: '.antileft on | off | status',
  groupOnly: true,
  adminOnly: true,
  botAdminNeeded: true,

  isAntiLeftEnabled,
  setAntiLeftEnabled,
  handleParticipantLeave,

  async execute(sock, msg, args, extra) {
    const { from, reply } = extra;
    const sub = (args[0] || '').toLowerCase();
    const current = isAntiLeftEnabled(from);

    if (!sub || sub === 'status') {
      return reply(
        `🛡️ *Hali ya Anti-Left:* ${current ? '✅ *IMEWASHWA (ON)*' : '❌ *IMEZIMWA (OFF)*'}

` +
        `Tumia:
` +
        `• *.antileft on* — kuwasha
` +
        `• *.antileft off* — kuzima`
      );
    }

    if (sub === 'on' || sub === 'enable' || sub === '1') {
      setAntiLeftEnabled(from, true);
      return reply('✅ *Anti-Left imewashwa!* Mtu yeyote atakayeondoka mwenyewe kwenye group hili atarudishwa kiotomatiki (ikiwa bot ni admin na faragha ya namba inaruhusu).');
    }

    if (sub === 'off' || sub === 'disable' || sub === '0') {
      setAntiLeftEnabled(from, false);
      return reply('❌ *Anti-Left imezimwa* kwenye group hili.');
    }

    return reply('❗ Tumia: *.antileft on*, *.antileft off*, au *.antileft status*');
  }
};
