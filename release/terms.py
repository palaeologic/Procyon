"""Standard terms, and the short identifiers Explorer uses in place of IRIs."""

from base64 import urlsafe_b64encode
from hashlib import sha256
import re
from typing import NamedTuple

RDF = "http://www.w3.org/1999/02/22-rdf-syntax-ns#"
RDFS = "http://www.w3.org/2000/01/rdf-schema#"
OWL = "http://www.w3.org/2002/07/owl#"
XSD = "http://www.w3.org/2001/XMLSchema#"
SKOS = "http://www.w3.org/2004/02/skos/core#"
DCTERMS = "http://purl.org/dc/terms/"
PROV = "http://www.w3.org/ns/prov#"
PROCYON = "https://w3id.org/procyon/vocab#"

# Procyon names its own nodes under this prefix, so no source may use it.
RESERVED = "urn:procyon:"

TYPE = "rdf_type"
SUBCLASS = "rdfs_subClassOf"
SUBPROPERTY = "rdfs_subPropertyOf"
DOMAIN = "rdfs_domain"
RANGE = "rdfs_range"
CHAIN = "procyon_chainOf"
OTHER_NAME = "skos_altLabel"

IDENTIFIER = re.compile(r"[A-Za-z0-9_-]{1,64}")


class Term(NamedTuple):
    iri: str
    label: str
    description: str


# The predicates an ontology declares only when it uses them.
SCHEMA = {
    SUBCLASS: Term(RDFS + "subClassOf", "Kind of",
                   "Everything in the first class also belongs to the second, broader class."),
    SUBPROPERTY: Term(RDFS + "subPropertyOf", "Kind of",
                      "Whenever the first relationship links two records, "
                      "the second, broader relationship links them too."),
    DOMAIN: Term(RDFS + "domain", "Starts from",
                 "The class of any record that a link of this relationship starts from."),
    RANGE: Term(RDFS + "range", "Leads to",
                "The class of any record, or the kind of value, "
                "that this relationship leads to."),
    CHAIN: Term(PROCYON + "chainOf", "Chain of",
                "Two to four links of the second relationship in a row "
                "are summed up as one link of the first."),
}

# A record graph may use these whatever its ontology says. Every ontology declares them all:
# declaring one on first use would show readers that some hidden graph had begun to use it.
COMMON = {
    TYPE: Term(RDF + "type", "Type", "The class a record belongs to."),
    "skos_exactMatch": Term(SKOS + "exactMatch", "Exact match",
                            "Two records describe the same thing closely enough to be used in "
                            "each other's place, and they stay separate records."),
    "skos_closeMatch": Term(SKOS + "closeMatch", "Close match",
                            "Two records describe similar things that can stand in for each "
                            "other in some uses, but not in all."),
    "owl_sameAs": Term(OWL + "sameAs", "Same as",
                       "The publisher states that two records describe one and the same thing, "
                       "and they stay separate records."),
    OTHER_NAME: Term(SKOS + "altLabel", "Also called",
                     "Another name of the record. Search finds the record by it too."),
}

# In order of precedence: when several rules reach one conclusion, the first explains it.
RULES = {
    "rule_subproperty": Term(PROCYON + "rule_subproperty", "Broader relationship",
                             "If two records are linked by a relationship that is a kind of a "
                             "broader one, the broader relationship links them too."),
    "rule_subclass": Term(PROCYON + "rule_subclass", "Broader class",
                          "If a record belongs to a class that is a kind of a broader class, "
                          "it belongs to the broader class too."),
    "rule_domain": Term(PROCYON + "rule_domain", "Class from where a link starts",
                        "If every link of a relationship starts from one class, "
                        "a record with such a link belongs to that class."),
    "rule_range": Term(PROCYON + "rule_range", "Class from where a link leads",
                       "If every link of a relationship leads to one class, "
                       "a record that such a link leads to belongs to that class."),
    "rule_chain": Term(PROCYON + "rule_chain", "Chained links",
                       "If two to four links of one relationship follow each other from record "
                       "to record, one summary link joins the first record to the last."),
}

STANDARD = {**SCHEMA, **COMMON, **RULES}
STANDARD_IRIS = {term.iri: key for key, term in STANDARD.items()}


class Names:
    """Gives every IRI its identifier and remembers which IRI each identifier stands for."""

    def __init__(self, namespaces: dict[str, str]) -> None:
        # The longest namespace wins when one lies inside another.
        self._namespaces = sorted(namespaces.items(), key=lambda pair: (-len(pair[0]), pair[0]))
        self._ids = dict(STANDARD_IRIS)
        self._iris = {key: iri for iri, key in STANDARD_IRIS.items()}
        self.collisions = 0

    def id(self, iri: str) -> str:
        known = self._ids.get(iri)
        if known is not None:
            return known
        key = self._shorten(iri)
        self._ids[iri] = key
        if self._iris.setdefault(key, iri) != iri:
            self.collisions += 1
        return key

    def iri(self, key: str) -> str:
        return self._iris[key]

    def _shorten(self, iri: str) -> str:
        for namespace, prefix in self._namespaces:
            if iri.startswith(namespace):
                key = prefix + iri[len(namespace):]
                if IDENTIFIER.fullmatch(key):
                    return key
                break
        digest = urlsafe_b64encode(sha256(iri.encode()).digest()).decode()
        return "x" + digest[:22]
