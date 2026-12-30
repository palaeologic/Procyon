/**
 * What a name says when its content isn't for everyone. It looks at whole words, because
 * "secretion" is no secret. procyon_django/choice.py has the same rule for Django projects.
 */
const PRIVATE = /passw(or)?d|passphrase|credential|e_?mail|(^|_)(pwd|session)|(^|_)secrets?(_|$)|token(s|_|$)|(access|api|auth|encryption|private|secret|signing|ssh)_?keys?(_|$)/;

/** "api_key", "apiKey" and "APIKey" are one name. */
export const snake = (name: string) => name.replace(/(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/g, "_").toLowerCase();

export const soundsPrivate = (name: string) => PRIVATE.test(snake(name));
