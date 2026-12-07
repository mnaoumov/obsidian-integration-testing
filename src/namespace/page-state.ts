/**
 * @file
 *
 * Types for the harness's page state: what a helper keeps on the page between evaluations, under
 * `window.__obsidianIntegrationTesting.state` rather than as a top-level `window` property of its own.
 *
 * Types only, so a serialized closure can name them: they are erased before the closure is turned into text.
 * Each helper still spells its own key out in the closure, since a closure cannot reach module scope at run time.
 */

/**
 * A window that may have no harness namespace yet, or a namespace with no page state yet: a page that has not
 * been bootstrapped, such as one a helper reaches before the first bootstrap.
 *
 * @typeParam State - The members of the page state the helper reads or writes.
 */
export interface OptionalPageStateHolder<State> {
  // eslint-disable-next-line typescript-dev-toolkit/readonly-interface-members -- Mutable: a helper creates the namespace when the page has none.
  __obsidianIntegrationTesting?: OptionalPageStateNamespace<State>;
}

/**
 * A harness namespace that may have no page state yet.
 *
 * @typeParam State - The members of the page state the helper reads or writes.
 */
export interface OptionalPageStateNamespace<State> {
  // eslint-disable-next-line typescript-dev-toolkit/readonly-interface-members -- Mutable: a helper creates the page state when the namespace has none.
  state?: State;
}

/**
 * A window whose harness namespace is known to exist, as it is inside every `evalInObsidian` callback.
 *
 * @typeParam State - The members of the page state the helper reads or writes.
 */
export interface PageStateHolder<State> {
  readonly __obsidianIntegrationTesting: PageStateNamespace<State>;
}

/**
 * The harness namespace, as far as its page state goes.
 *
 * @typeParam State - The members of the page state the helper reads or writes.
 */
export interface PageStateNamespace<State> {
  readonly state: State;
}
