class RateLimiter {
  constructor(windowMs = 1000, maxRequests = 5) {
    this.windowMs = windowMs;
    this.maxRequests = maxRequests;
    this.timestamps = new Map(); // key -> [timestamps]
    // cleanup timer that prunes entries older than windowMs
    this._pruneTimer = setInterval(() => this._pruneAll(), this.windowMs);
    this._pruneTimer.unref();
  }

  _pruneAll() {
    const now = Date.now();
    for (const [key, times] of this.timestamps.entries()) {
      const filtered = times.filter(t => now - t <= this.windowMs);
      if (filtered.length === 0) {
        this.timestamps.delete(key);
      } else {
        this.timestamps.set(key, filtered);
      }
    }
  }

  // allow a request for the given key
  allow(key) {
    const now = Date.now();
    let times = this.timestamps.get(key);
    if (!times) {
      times = [];
      this.timestamps.set(key, times);
    }
    // prune old entries
    const filtered = times.filter(t => now - t <= this.windowMs);
    if (filtered.length >= this.maxRequests) {
      return false;
    }
    filtered.push(now);
    this.timestamps.set(key, filtered);
    return true;
  }

  // optional: get current count for debugging
  getCount(key) {
    const times = this.timestamps.get(key);
    return times ? times.length : 0;
  }
}

module.exports = RateLimiter;