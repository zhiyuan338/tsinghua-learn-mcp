// 只在当前服务进程短暂保存预览、查新分页。即使用户不再调用工具，也要按时释放。
export class TemporaryStore {
  #items = new Map();
  constructor(ttl, limit) {
    this.ttl = ttl;
    this.limit = limit;
  }

  get size() { return this.#items.size; }

  set(key, value) {
    this.delete(key);
    if (this.size >= this.limit) this.delete(this.#items.keys().next().value);
    const timer = setTimeout(() => this.delete(key), this.ttl);
    timer.unref?.();
    this.#items.set(key, { value, expires: Date.now() + this.ttl, timer });
  }

  get(key) {
    const item = this.#items.get(key);
    if (!item) return;
    // 唤醒电脑后计时器可能尚未执行。
    if (Date.now() >= item.expires) this.delete(key);
    else return item.value;
  }

  delete(key) {
    const item = this.#items.get(key);
    if (!item) return;
    clearTimeout(item.timer);
    this.#items.delete(key);
  }

  clear() {
    for (const key of this.#items.keys()) this.delete(key);
  }
}
