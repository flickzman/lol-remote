// Auto-accept / auto-ban / auto-pick. Runs after every poll.
class Auto {
  constructor(lcu, getConfig, log) {
    this.lcu = lcu;
    this.cfg = getConfig;
    this.log = log;
    this.reset();
  }

  reset() {
    this.acceptAt = 0;        // when auto-accept will fire
    this.acceptCancelled = false;
    this.manual = new Set();  // action ids the user hovered themselves
    this.autoHover = new Map(); // action id -> champion we hovered
    this.lastSent = new Map();  // action id -> timestamp (cooldown)
    this.locked = new Set();
    this.gameId = null;
  }

  // Called by the phone when the user hovers/locks by hand.
  markManual(actionId) { this.manual.add(actionId); }
  cancelAccept() { this.acceptCancelled = true; this.acceptAt = 0; }

  status() {
    return {
      acceptAt: this.acceptAt || 0,
      acceptCancelled: this.acceptCancelled,
    };
  }

  async tick(st) {
    const c = this.cfg();
    if (st.phase !== 'ReadyCheck') { this.acceptAt = 0; this.acceptCancelled = false; }
    if (st.phase !== 'ChampSelect' && this.gameId !== null) this.reset();

    try {
      if (st.phase === 'ReadyCheck') await this.readyCheck(st, c);
      if (st.phase === 'ChampSelect' && st.champSelect) await this.champSelect(st.champSelect, c);
    } catch (e) {
      this.log('Auto error: ' + e.message);
    }
  }

  async readyCheck(st, c) {
    const rc = st.readyCheck;
    if (!c.autoAccept.enabled || this.acceptCancelled || !rc) return;
    if (rc.state !== 'InProgress' || rc.response !== 'None') return;
    if (!this.acceptAt) {
      this.acceptAt = Date.now() + Math.max(0, +c.autoAccept.delay || 0) * 1000;
      return;
    }
    if (Date.now() >= this.acceptAt) {
      this.acceptAt = 0;
      this.acceptCancelled = true; // only once per ready check
      await this.lcu.accept();
      this.log('Auto-accepted match');
    }
  }

  candidates(lists, role) {
    const seen = new Set();
    const out = [];
    for (const id of [...(lists[role] || []), ...(lists.default || [])]) {
      if (!seen.has(id)) { seen.add(id); out.push(id); }
    }
    return out;
  }

  choose(cs, type, c) {
    const role = cs.role || 'default';
    const others = new Set([...cs.banned, ...cs.picked.filter((id) => id !== cs.myChampion), ...cs.intents]);
    if (type === 'ban') {
      const ok = cs.bannable.length ? new Set(cs.bannable) : null;
      return this.candidates(c.bans, role).find((id) => !others.has(id) && (!ok || ok.has(id))) || 0;
    }
    const ok = new Set(cs.pickable.length ? cs.pickable : this.lcu.owned);
    return this.candidates(c.picks, role).find((id) => !others.has(id) && ok.has(id)) || 0;
  }

  coolingDown(actionId) {
    const t = this.lastSent.get(actionId) || 0;
    if (Date.now() - t < 1500) return true;
    this.lastSent.set(actionId, Date.now());
    return false;
  }

  isManual(a) {
    if (this.manual.has(a.id)) return true;
    // Hovered in the client itself (not by us)?
    return a.championId && a.championId !== this.autoHover.get(a.id);
  }

  async champSelect(cs, c) {
    this.gameId = cs.gameId;

    // Planning phase: declare pick intent.
    if (c.autoPick.enabled && cs.timerPhase === 'PLANNING' && cs.nextPick && !cs.nextPick.inProgress) {
      const a = cs.nextPick;
      if (!this.isManual(a)) {
        const want = this.choose(cs, 'pick', c);
        if (want && want !== a.championId && !this.coolingDown(a.id)) {
          await this.lcu.hover(a.id, want);
          this.autoHover.set(a.id, want);
        }
      }
    }

    const a = cs.current;
    if (!a || this.locked.has(a.id)) return;
    const opt = a.type === 'ban' ? c.autoBan : c.autoPick;
    if (!opt.enabled) return;

    let champ = a.championId;
    if (!this.isManual(a)) {
      const want = this.choose(cs, a.type, c);
      if (want && want !== a.championId && !this.coolingDown(a.id)) {
        await this.lcu.hover(a.id, want);
        this.autoHover.set(a.id, want);
        this.log(`Auto-hovered ${this.name(want)} (${a.type})`);
      }
      champ = want || champ;
    }

    if (opt.mode === 'lock' && champ) {
      const left = cs.deadline - Date.now();
      if (left <= (+opt.lockAt || 0) * 1000) {
        this.locked.add(a.id);
        try { await this.lcu.lock(a.id, champ); } catch (e) { this.locked.delete(a.id); throw e; }
        this.log(`Auto-${a.type === 'ban' ? 'banned' : 'locked'} ${this.name(champ)}`);
      }
    }
  }

  name(id) {
    const ch = (this.lcu.champions || []).find((x) => x.id === id);
    return ch ? ch.name : '#' + id;
  }
}

module.exports = { Auto };
