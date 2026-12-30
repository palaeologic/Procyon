/** What someone pastes into a terminal or a notebook to ask from there. The token is never written into it. */
import type { Example } from "../contract/session";

export type Language = Example["language"];
/** How a question in each language travels, and the forms of an answer that a person or a spreadsheet can read. */
export const SENT = {
  sparql: { path: "/sparql", type: "application/sparql-query", accept: "text/csv, text/turtle" },
  graphql: { path: "/graphql", type: "application/json", accept: "application/json" },
} as const;

const quoted = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;
/** The token goes in through a pipe, because other people on the same computer can see what a command was started with. */
export function curl(language: Language, query: string, origin: string): string {
  const { path, type, accept } = SENT[language];
  return `printf 'Authorization: Bearer %s' "$PROCYON_TOKEN" | curl --header @- \\
  --header 'Content-Type: ${type}' --header 'Accept: ${accept}' \\
  --data-binary ${quoted(language === "graphql" ? JSON.stringify({ query }) : query)} \\
  ${origin}${path}
`;
}

/** Needs nothing but Python itself. */
export function python(language: Language, query: string, origin: string): string {
  const { path, type, accept } = SENT[language], graphql = language === "graphql";
  // What Python would read differently between its quotes is written as JSON, which it reads the same way.
  const text = /\\|"""/.test(query) ? JSON.stringify(query) : `"""\n${query}\n"""`;
  return `import ${graphql ? "json, os" : "os"}
from getpass import getpass
from urllib.error import HTTPError
from urllib.request import Request, urlopen

token = os.environ.get("PROCYON_TOKEN") or getpass("Token: ")
query = ${text}
request = Request("${origin}${path}", ${graphql ? 'json.dumps({"query": query})' : "query"}.encode(), {
    "Authorization": "Bearer " + token,
    "Content-Type": "${type}",
    "Accept": "${accept}",
})
try:
    with urlopen(request) as response:
        print(response.read().decode())
except HTTPError as error:
    print(error.read().decode())
`;
}
