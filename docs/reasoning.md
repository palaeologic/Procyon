# Reasoning

Procyon works out what follows from your records and your ontology, and can say why for each result. This page is for people who know OWL a little. It says what Procyon does with each part of OWL 2, how to write rules of your own, and where it stops.

This opens an ontology with every rule switched on, and then with [rules of your own](#your-own-rules) as well:

```sh
bun run open my-ontology.ttl
bun run open my-ontology.ttl my.rules
```

Conclusions are calculated once, when data is released. [Release](release.md#reasoning) explains how that fits together with versions and access.

Rules are about instances. An ontology with hardly any is shown with its classes as records, and then most rules have nothing to work with. `--show instances` shows the instances instead.

## What it looks like

This ontology defines two classes. The records say that a cell expresses CD3 and CD4, and nothing else:

```turtle
:TCell owl:equivalentClass [ a owl:Class ; owl:intersectionOf ( :Cell
    [ a owl:Restriction ; owl:onProperty :expresses ; owl:hasValue :CD3 ] ) ] .
:HelperTCell owl:equivalentClass [ a owl:Class ; owl:intersectionOf ( :TCell
    [ a owl:Restriction ; owl:onProperty :expresses ; owl:hasValue :CD4 ] ) ] .

:Th1 a :Cell ; rdfs:label "Th1 cell" ; :expresses :CD3, :CD4 .
```

Explorer shows "Th1 cell" as a Helper T cell, marked as calculated. "Why?" answers with the facts behind it:

1. Th1 cell → Type → T cell. *Calculated, and has a "Why?" of its own.*
2. Th1 cell → Expresses → CD4. *Original.*

By this rule: **Definition of Helper T cell.** Whatever is a T cell and expresses CD4 is a Helper T cell.

The first fact leads one step further down, to the recorded ones. Every explanation ends there.

## Switch rules on

The `rules` of a [release configuration](release.md#configuration) say what may be concluded. `bun run open` and `draft` switch all of them on. Whatever isn't switched on is left out and counted.

| Name | What it uses |
|---|---|
| `subproperty`, `subclass` | `rdfs:subPropertyOf`, `rdfs:subClassOf` |
| `domain`, `range` | `rdfs:domain`, `rdfs:range`, for links |
| `attribute` | `rdfs:domain`, for attributes |
| `equivalent` | `owl:equivalentClass` and `owl:equivalentProperty` between two names |
| `inverse`, `symmetric`, `transitive` | `owl:inverseOf`, `owl:SymmetricProperty`, `owl:TransitiveProperty` |
| `propertychain` | `owl:propertyChainAxiom` |
| `definitions` | Class expressions, such as `owl:intersectionOf` or `owl:someValuesFrom` |
| `same` | `owl:FunctionalProperty`, `owl:InverseFunctionalProperty`, `owl:hasKey`, "at most one" |
| `contradictions` | Everything that says what can't be, such as `owl:disjointWith` |
| `swrl` | SWRL rules inside the ontology |
| `chain` | `procyon:chainOf`, two to four links summed up as one. It is no part of OWL |

A characteristic such as "transitive" is a standard rule with fixed words, and the statement in your ontology is one of the premises. An axiom with an expression becomes a rule of its own, with a sentence made from your labels. **Definitions** lists all of them.

What a class expression concludes decides which name it needs. "At most one nucleus" belongs to `same`, "never expresses CD8" to `contradictions`, and everything else to `definitions`.

## What Procyon does with OWL 2

An expression means one thing as a condition and another as a consequence. "Whatever expresses some CD4 is a helper cell" is easy to check. "A helper cell expresses some CD4" only says that such a thing exists. Procyon never makes up a record, so no link follows. It is still [good for something](#what-exists-without-a-name). `owl:equivalentClass` counts both ways, each as far as it goes.

### Class expressions

| Construct | As a condition | As a consequence | Example |
|---|---|---|---|
| A class with a name | Yes | Yes | |
| `owl:intersectionOf` | Yes | Yes | A helper cell is a T cell *and* expresses CD4 |
| `owl:unionOf` | Yes | No | A lymphocyte is a B cell *or* a T cell. Every B cell is one, but not every lymphocyte is known to be a B cell |
| `owl:complementOf` | No | Yes | A helper cell is *not* a B cell. If one is both, that is a contradiction |
| `owl:oneOf` | Yes | Partly | One of CD4 and CD8. As a consequence only for a list of one |
| `owl:someValuesFrom` | Yes | Partly | Whatever secretes *some* cytokine is a secreting cell. As a consequence it leads to classes, never to a link |
| `owl:allValuesFrom` | No | Yes | A helper cell activates *only* cells. Then whatever it activates is a cell |
| `owl:hasValue` | Yes | Yes | Whatever expresses CD3 is a T cell, and every T cell expresses CD3 |
| `owl:hasSelf` | Yes | Yes | Whatever activates itself |
| At least 1 | Yes | Partly | The same as "some" |
| At least 2 or more | No | Partly | As a consequence it counts as "at least 1" |
| At most 0 | No | Yes | A contradiction if there is a link |
| At most 1 | No | Yes | Two links lead to the "same" record |
| Exactly 0 or 1 | No | Partly | The half that says "at most", and "at least 1" as above |
| Exactly 2 or more | No | Partly | As "at least 1" |
| At most 2 or more | No | No | |

"Some", "only", "has value" and the numbers work with a class (`owl:onClass`) and with a relationship turned around (`owl:inverseOf`).

For attributes, a condition can be a value, a list of values, the declared datatype, or a size between `xsd:minInclusive`, `xsd:minExclusive`, `xsd:maxInclusive` and `xsd:maxExclusive`. Numbers are compared by size, whatever their datatype. Patterns, lengths and other ranges can't be used. Attributes are never concluded, so "has value" with a text or number is a condition only. To check what values look like, use [shapes](release.md#shapes).

### What exists without a name

"Every helper T cell expresses some CD4" doesn't say which one. Procyon adds no link and no record for it. But if another definition says that whatever expresses some CD4 is a CD4-positive cell, then every helper T cell is one. That needs no name, so Procyon concludes it, and says why:

> **Definition of CD4-positive cell.** Whatever is a Helper T cell is a CD4-positive cell, because every Helper T cell expresses a CD4.

This is how ontology editors sort classes. The Margherita of the well-known pizza tutorial becomes a cheesy pizza here too. It works across broader classes and relationships, `rdfs:domain`, transitive relationships, chains, and definitions that build on each other, also when a record brings one part itself. Contradictions are found the same way: "Nothing is both a Vegetarian pizza and an American, because every American has topping a Peperoni sausage, which is a Meat."

Only what is certain counts. Nothing is concluded from where else the unnamed thing may be linked to, which is where inverse and symmetric relationships, `rdfs:range`, "only" and "at most" would come in. One rare case is left out as well: a record is linked to another one, whose class always has a further link, and the two add up only through a chain or through a narrower relationship that is transitive.

### Axioms

| Construct | Used | What follows |
|---|---|---|
| `rdfs:subClassOf`, `owl:equivalentClass` | Yes | Between names and expressions, as above |
| `owl:disjointWith`, `owl:AllDisjointClasses` | Yes | A contradiction for a record in both |
| `owl:disjointUnionOf` | Partly | The parts belong to the class and don't overlap. That nothing else does isn't used |
| `rdfs:subPropertyOf`, `owl:equivalentProperty` | Yes | For links |
| `owl:propertyChainAxiom` | Yes | Secretes, then activates: influences |
| `owl:inverseOf` | Yes | Secreted by, from Secretes |
| `rdfs:domain`, `rdfs:range` | Yes | The class at either end, also with an expression |
| `owl:TransitiveProperty`, `owl:SymmetricProperty` | Yes | Part of a part. Next to, both ways |
| `owl:FunctionalProperty`, `owl:InverseFunctionalProperty` | Yes | "Same as", or a contradiction between two values |
| `owl:hasKey` | Yes | "Same as" for records that share a value for each key |
| `owl:AsymmetricProperty`, `owl:IrreflexiveProperty`, `owl:propertyDisjointWith`, `owl:AllDisjointProperties` | Yes | Contradictions |
| `owl:ReflexiveProperty` | No | It would link every record to itself |
| `rdfs:range` with a datatype | No | It says that the relationship is an attribute. Shapes check values |
| `owl:sameAs`, `owl:differentFrom`, `owl:AllDifferent` | Yes | See [Same as](#same-as) and [Contradictions](#contradictions) |
| `owl:NegativePropertyAssertion` | Yes | A contradiction if the link or value is there after all |
| A record that belongs to an expression | No | Say it with a class that has a name |
| `rdfs:Datatype` with a definition, `owl:topObjectProperty` and its relatives | No | |
| Annotations | Partly | Names and descriptions. Others have no effect |
| `owl:imports` | No | Procyon downloads nothing. Add the other file to the same graph |

The summary of `publish`, `check` and `open` says how many statements had no effect, and counts those that no rule can use by kind:

```
no rule can use: statements that something exists, without saying what (12)
```

### Compared with OWL 2 RL

[OWL 2 RL](https://www.w3.org/TR/owl2-profiles/#OWL_2_RL) is the part of OWL 2 that is made for rules. Procyon covers it with these differences:

- **Facts are not copied between records that are the same.** This leaves out the rules eq-rep-s, eq-rep-p and eq-rep-o.
- **Attributes are used and never concluded.** So `rdfs:subPropertyOf` between attributes has no effect.
- **Values are not checked against their datatype.** Shapes do that, before anything is concluded.
- **Conclusions are about records.** Nothing new is stated about classes and relationships themselves.
- **An explanation has 100 steps at most.** Whatever would need more is left out, with a note.
- **It goes further** with [what exists without a name](#what-exists-without-a-name), `owl:hasSelf`, half of `owl:disjointUnionOf`, sizes of values, "at least one", SWRL and rules of your own.

A test compares Procyon with [owlrl](https://github.com/RDFLib/OWL-RL), a separate implementation, on small random ontologies. We ran it with 6,000 of them and 101,259 conclusions. Apart from the differences above, both agreed on all of them. A second test gives everything that must exist a record of its own, and checks that the same follows without them. We ran it with more than 12,000 random ontologies. Nothing was wrong, and one conclusion was missing, of the rare kind that the section above leaves out.

## Your own rules

Rules go into a text file. This one works with the ontology in [release/tests/cells.ttl](../release/tests/cells.ttl):

```
PREFIX : <https://example.org/cells#>

RULE "Influences through a messenger"
"A cell that secretes a messenger influences every cell the messenger activates."
IF   { ?cell :secretes ?messenger . ?messenger :activates ?other }
THEN { ?cell :influences ?other }

RULE "Weak staining"
"A staining diluted more than 100 times is weak."
IF   { ?staining :dilution ?times . FILTER(?times > 100) }
THEN { ?staining a :WeakStaining }
```

Name the file in the entry of the ontology, or give it to `bun run open` with the ending `.rules`:

```json
{ "id": "definitions", "role": "ontology", "ownRules": "own.rules", … }
```

Rules work on tables and databases too. The file that `bun run import` writes has the names to use. If a rule concludes a class that your data doesn't have, such as "Weak staining", declare the class in a small Turtle file and open that as well:

```sh
bun run open staining.csv extra.ttl my.rules
```

Readers see the name and the sentence with every conclusion, so write them for people. The patterns look like those of SPARQL:

- **IF** holds links and classes, separated by a dot. `a` stands for "belongs to the class". The order you write them in is the order in which "Why?" shows the facts.
- **A pattern can match an attribute** as well as a link. The attribute is then one of the reasons.
- **FILTER** compares with `=`, `!=`, `<`, `<=`, `>`, `>=` or `IN (…)`, and `&&` joins several comparisons. Only numbers, dates and times have a size. `?a != ?b` means that they are two separate records.
- **THEN** holds one conclusion: a class or a link that your ontology declares. An attribute can't be concluded.
- **To find what shouldn't be**, conclude that the record belongs to `<http://www.w3.org/2002/07/owl#Nothing>`. It then gets a note with your sentence.
- **There is no "not" and no "or".** Conclusions would depend on what is missing. Write one rule for each case of an "or".
- `#` starts a comment.

A mistake stops the release and names the file, the line and what is wrong. Rules can build on each other, on conclusions from OWL and on themselves.

Your rules become part of the ontology graph. Everyone who can read that graph sees their names and sentences, and changing a rule needs a new version of the graph.

### Rules across sources

A rule can bring two sources together when both hold the same value, such as the symbol of a gene:

```sh
bun run open postgres://reader@localhost/lab cells.ttl genes.csv my.rules
```

Each file, table and database stays a source of its own. "Why?" says for every fact which of them it comes from, and in which version. If two sources each have their own record for the same thing, a rule can conclude `owl:sameAs` between them, which needs no declaration. [This example](../examples/django-lab/README.md#6-bring-in-an-ontology) links the markers in the database of a lab with an ontology about immune cells.

In a release for others, say in the configuration [which record graphs belong together](release.md#conclusions-from-several-record-graphs). They need the same audience. Only people who may read all of them see what follows, and for everyone else it leaves no trace.

### SWRL

SWRL rules in the ontology file work if they use classes, relationships, attributes as conditions, "same as", "different from", and the comparisons `equal`, `notEqual`, `lessThan`, `lessThanOrEqual`, `greaterThan` and `greaterThanOrEqual` between a variable and a value or another variable. "Different from" needs a statement that says so, as OWL asks for. A rule with several conclusions becomes several rules. Readers see its `rdfs:label`, its `rdfs:comment`, and a sentence that says what it does. Rules with other parts, and disabled ones, are counted.

## Contradictions

Data and definitions don't always fit together. That never stops a release, and nothing is removed. The record gets a note that says what is wrong:

> **Contradiction.** "Sample 7 is a T cell" and "Sample 7 is a B cell" can't both be true. Nothing is both a T cell and a B cell.

Each class and link in the note that is calculated has a "Why?" on the record. Either a recorded fact is wrong, or a definition says more than it should. A record gets one note for each rule, even if several facts break it.

A record graph may link records with `owl:differentFrom` when `contradictions` is switched on.

## Same as

From "each cell has one nucleus at most" and two recorded nuclei, OWL concludes that both are the same. Procyon adds a "Same as" link between the two records, with its proof. "Same as" counts in both directions, and adds up: what is the same as the same record is the same.

**Facts are not copied from one record to the other**, and records are never merged. A wrong "Same as" would otherwise spread, and nobody could see where it began. So a rule can miss something that is only recorded for the other one.

Large groups are a sign of a value that means "unknown". Each record is then the same as every other one, and the release stops at one of the limits below.

## Limits

| Limit | What happens |
|---|---|
| 100 steps in one explanation, such as 101 links of a transitive relationship in a row | The conclusion is left out. The record it starts from gets a note |
| 5 million conclusions in one graph | The release stops and names the rule to look at |
| 50 million combinations of facts to try, for one graph of conclusions | The same |
| 100 alternatives in one expression | The axiom isn't used, and is counted |

The numbers are fixed, so the same input always stops at the same place. `procyon:chainOf` keeps its own limit of [four links](release.md#why-chains-stop-at-four-links).

## Which explanation you see

Often there are several ways to a conclusion. Procyon keeps one: the one with the fewest steps in all. Between equally short ones the order of the rules decides, then the number of facts, then the order of identifiers. The same input always gives the same explanation, byte for byte, and no explanation runs in a circle.

Links of a transitive relationship are added up from the front: the first link, and what follows from its other end. Each "Why?" then takes you one link further.

## Time and memory

`python bench/release.py --owl` publishes 100,000 made-up records with 495,000 facts and attributes. Their ontology needs every kind of rule except SWRL, and 1,386,421 conclusions follow. Measured with Python 3.10 on an 8-core Apple silicon laptop with 32 GB that was also doing other work:

| Step | Seconds | Peak memory |
|---|---|---|
| Read and check | 9 | 0.7 GB |
| Calculate and explain the conclusions | 23 | 1.2 GB |
| Write files | 25 | 1.5 GB |
| **`publish`, all steps** | **57** | **1.5 GB** |
| **`verify`** | **51** | **1.5 GB** |

The RDF with all proofs took 3.5 GB. Explorer reads the 78 MB that it needs in 1.2 seconds, keeps 0.3 GB in memory, and answers searches, counts and questions within about 50 milliseconds. At the limit of 5 million conclusions, reasoning alone takes about a minute and 3 GB of memory.
