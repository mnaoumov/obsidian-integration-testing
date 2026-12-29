/**
 * @file
 *
 * The distinct error the desktop CDP transport raises when the socket a command
 * travels on is closed before the command is answered.
 *
 * It exists as a type so `evaluate()` can tell it apart: on a harness-owned
 * instance a closed socket is usually the first sign that the instance is gone,
 * and that is reported by name (see `owned-instance/closed-socket-cause.ts`).
 */

/**
 * Thrown when a CDP socket closes under a command, or was closed before it was sent.
 */
export class CdpSocketClosedError extends Error {
  /**
   * Creates the error.
   *
   * @param message - What happened to the socket.
   */
  public constructor(message: string) {
    super(message);
    this.name = 'CdpSocketClosedError';
  }
}
