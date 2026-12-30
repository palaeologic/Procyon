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
CONCLUDES = "procyon_concludes"
INVERSE = "owl_inverseOf"
EQUIVALENT_CLASS = "owl_equivalentClass"
EQUIVALENT_PROPERTY = "owl_equivalentProperty"
DISJOINT = "owl_disjointWith"
DISJOINT_PROPERTY = "owl_propertyDisjointWith"
SYMMETRIC = "owl_SymmetricProperty"
TRANSITIVE = "owl_TransitiveProperty"
FUNCTIONAL = "owl_FunctionalProperty"
INVERSE_FUNCTIONAL = "owl_InverseFunctionalProperty"
ASYMMETRIC = "owl_AsymmetricProperty"
IRREFLEXIVE = "owl_IrreflexiveProperty"
NOTHING = "owl_Nothing"
SAME = "owl_sameAs"
DIFFERENT = "owl_differentFrom"
OTHER_NAME = "skos_altLabel"

IDENTIFIER = re.compile(r"[A-Za-z0-9_-]{1,64}")
ESCAPES = {code: f"\\u{code:04X}" for code in [*range(0x20), 0x7F]}
ESCAPES |= {ord(char): "\\" + short for char, short in {
    "\b": "b", "\t": "t", "\n": "n", "\f": "f", "\r": "r", '"': '"', "\\": "\\"}.items()}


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
    CONCLUDES: Term(PROCYON + "concludes", "Concludes",
                    "What a record gets when this rule applies to it."),
    INVERSE: Term(OWL + "inverseOf", "Opposite of",
                  "A link of the first relationship says the same as a link of the second one "
                  "in the other direction."),
    EQUIVALENT_CLASS: Term(OWL + "equivalentClass", "Means the same as",
                           "Every record in one of the two classes belongs to the other one too."),
    EQUIVALENT_PROPERTY: Term(OWL + "equivalentProperty", "Means the same as",
                              "Whenever one of the two relationships links two records, "
                              "the other one links them too."),
    DISJOINT: Term(OWL + "disjointWith", "Separate from",
                   "No record belongs to both classes."),
    DISJOINT_PROPERTY: Term(OWL + "propertyDisjointWith", "Separate from",
                            "The two relationships never lead from the same record "
                            "to the same other record."),
}

# What an ontology can say about a relationship by giving it one of these classes.
CHARACTERISTICS = {
    SYMMETRIC: Term(OWL + "SymmetricProperty", "Symmetric relationship",
                    "Each of its links counts in both directions."),
    TRANSITIVE: Term(OWL + "TransitiveProperty", "Transitive relationship",
                     "Its links add up. If it leads from a first record to a second and from there "
                     "to a third, it leads from the first to the third."),
    FUNCTIONAL: Term(OWL + "FunctionalProperty", "Functional relationship",
                     "It leads from each record to one other record or value at most."),
    INVERSE_FUNCTIONAL: Term(OWL + "InverseFunctionalProperty", "Inverse functional relationship",
                             "It leads to each record or value from one record at most."),
    ASYMMETRIC: Term(OWL + "AsymmetricProperty", "Asymmetric relationship",
                     "If it leads from one record to another, it never leads back."),
    IRREFLEXIVE: Term(OWL + "IrreflexiveProperty", "Irreflexive relationship",
                      "It never leads from a record to itself."),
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
    SAME: Term(OWL + "sameAs", "Same as",
               "The publisher states that two records describe one and the same thing, "
               "and they stay separate records."),
    OTHER_NAME: Term(SKOS + "altLabel", "Also called",
                     "Another name of the record. Search finds the record by it too."),
}

# Said about "Same as" where rules can conclude it too.
SAME_BY_RULE = ("Two records describe one and the same thing. They stay separate records, and "
                "what is said about one of them isn't copied to the other.")

# Two terms that only matter to rules. A rule that concludes "Nothing" has found a contradiction.
FOR_RULES = {
    DIFFERENT: Term(OWL + "differentFrom", "Different from",
                    "The publisher states that two records describe two different things."),
    NOTHING: Term(OWL + "Nothing", "Nothing", "No record can belong to this class."),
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
    "rule_equivalent": Term(PROCYON + "rule_equivalent", "Same meaning",
                            "If two classes or two relationships mean the same, "
                            "whatever holds for one of them holds for the other too."),
    "rule_chain": Term(PROCYON + "rule_chain", "Chained links",
                       "If two to four links of one relationship follow each other from record "
                       "to record, one summary link joins the first record to the last."),
    "rule_attribute": Term(PROCYON + "rule_attribute", "Class from an attribute",
                           "If only one class has an attribute, "
                           "a record with that attribute belongs to that class."),
    "rule_inverse": Term(PROCYON + "rule_inverse", "Opposite direction",
                         "If one relationship is the opposite of another, each link of one is "
                         "also a link of the other in the other direction."),
    "rule_symmetric": Term(PROCYON + "rule_symmetric", "Both directions",
                           "If a relationship is symmetric, "
                           "each of its links counts in the other direction too."),
    "rule_transitive": Term(PROCYON + "rule_transitive", "Links that add up",
                            "If a relationship is transitive and leads from a first record to a "
                            "second and from there to a third, it leads from the first to the "
                            "third."),
    "rule_functional": Term(PROCYON + "rule_functional", "One target at most",
                            "If a relationship leads from each record to one other at most, two "
                            "records that it leads to from the same record are the same."),
    "rule_inversefunctional": Term(PROCYON + "rule_inversefunctional", "One origin at most",
                                   "If a relationship leads to each record from one other at "
                                   "most, two records that it comes from are the same."),
    "rule_same": Term(PROCYON + "rule_same", "Same in every direction",
                      "If a first record is the same as a second, the second is the same as the "
                      "first. Two records that are the same as a third are the same."),
    "rule_contradictions": Term(PROCYON + "rule_contradictions", "Contradictions",
                                "If what is said about a record can't all be true according to "
                                "the definitions, the record gets a note. Nothing is removed."),
}

# What a release can switch on. A name without a standard rule lets the ontology's own axioms of
# that kind become rules.
SWITCHES = {
    "subproperty": ("rule_subproperty",), "subclass": ("rule_subclass",),
    "domain": ("rule_domain",), "range": ("rule_range",), "chain": ("rule_chain",),
    "equivalent": ("rule_equivalent",), "attribute": ("rule_attribute",),
    "inverse": ("rule_inverse",), "symmetric": ("rule_symmetric",),
    "transitive": ("rule_transitive",), "propertychain": ("propertychain",),
    "definitions": ("definitions",),
    "same": ("rule_functional", "rule_inversefunctional", "rule_same"),
    "contradictions": ("rule_contradictions",), "swrl": ("swrl",),
}
# The rule that makes use of a statement in the ontology. Without it the statement is left out.
NEEDS = {
    INVERSE: "rule_inverse", SYMMETRIC: "rule_symmetric", TRANSITIVE: "rule_transitive",
    EQUIVALENT_CLASS: "rule_equivalent", EQUIVALENT_PROPERTY: "rule_equivalent",
    FUNCTIONAL: "rule_functional", INVERSE_FUNCTIONAL: "rule_inversefunctional",
    DISJOINT: "rule_contradictions", DISJOINT_PROPERTY: "rule_contradictions",
    ASYMMETRIC: "rule_contradictions", IRREFLEXIVE: "rule_contradictions",
}

STANDARD = {**SCHEMA, **CHARACTERISTICS, **COMMON, **FOR_RULES, **RULES}
STANDARD_IRIS = {term.iri: key for key, term in STANDARD.items()}


def literal(value: str, datatype: str = "", language: str = "") -> str:
    """A value the way N-Triples writes it."""
    text = f'"{value.translate(ESCAPES)}"'
    if language:
        return f"{text}@{language}"
    return f"{text}^^<{XSD}{datatype}>" if datatype else text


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
