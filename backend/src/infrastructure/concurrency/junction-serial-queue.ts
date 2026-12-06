export class JunctionSerialQueue {
  private readonly tails = new Map<string, Promise<void>>();

  run<T>(junctionId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(junctionId) ?? Promise.resolve();
    const result = previous.then(operation);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    this.tails.set(junctionId, tail);
    void tail.then(() => {
      if (this.tails.get(junctionId) === tail) {
        this.tails.delete(junctionId);
      }
    });
    return result;
  }
}
