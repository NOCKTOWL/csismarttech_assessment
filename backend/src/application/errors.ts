export class JunctionNotFoundError extends Error {
  constructor(junctionId: string) {
    super(`Junction ${junctionId} was not found`);
    this.name = "JunctionNotFoundError";
  }
}

export class JunctionConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JunctionConflictError";
  }
}

export class ControllerCommandNotFoundError extends Error {
  constructor(commandId: string) {
    super(`Controller command ${commandId} was not found`);
    this.name = "ControllerCommandNotFoundError";
  }
}
