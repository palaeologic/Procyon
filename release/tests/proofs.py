"""A second, tiny opinion on proofs. It shares no code with the reasoner but the shape of a rule."""

from collections.abc import Collection, Iterator, Sequence
from typing import Any

from release.reasoner import Fact, Inference, Proof, Rule, Value, infer
from release.rules import measure
from release.terms import RULES

Written = tuple[str, list[tuple], list[Fact]]


def explain(records: Sequence[Fact], ontology: Sequence[Fact], rules: Collection[str] = RULES,
            values: Sequence[Value] = (), own: Collection[Rule] = (),
            described: Collection[str] | None = None) -> dict[Fact, Written]:
    """Every conclusion with its rule and its premises written out, after checking all of them."""
    found = infer(records, ontology, rules, values, own, described)
    check(found, records, ontology, values, own)
    statements = [*records, *values, *found.conclusions]
    return {fact: (proof.rule, [statements[i] for i in proof.records],
                   [ontology[i] for i in proof.ontology])
            for fact, proof in found.conclusions.items()}


def check(found: Inference, records: Sequence[Fact], ontology: Sequence[Fact],
          values: Sequence[Value], own: Collection[Rule]) -> None:
    """Fail unless every proof leads to its conclusion, from premises that need fewer steps."""
    rules = {rule.key: rule for rule in own}
    conclusions = list(found.conclusions)
    statements: list[tuple] = [*records, *values, *conclusions]
    first = len(records) + len(values)
    steps = [0] * first + [proof.steps for proof in found.conclusions.values()]
    assert conclusions == sorted(conclusions) or not own, "conclusions out of order"
    assert not set(conclusions) & set(records), "a recorded fact was concluded"

    def follows(proof: Proof, conclusion: Fact) -> bool:
        premises = [statements[i] for i in proof.records]
        definitions = [ontology[i] for i in proof.ontology]
        if proof.rule in rules:
            return not definitions and any(
                _filled(rules[proof.rule].then, bound) == conclusion
                for bound in _matches(rules[proof.rule], premises))
        return conclusion in STANDARD[proof.rule](premises, definitions)

    for i, (conclusion, proof) in enumerate(found.conclusions.items(), first):
        assert follows(proof, conclusion), f"{conclusion} doesn't follow by {proof}"
        assert proof.steps == 1 + sum(steps[j] for j in proof.records), "steps don't add up"
        assert all(steps[j] < steps[i] for j in proof.records), "a circle"
    for record, proof in found.contradictions:
        values_differ = proof.rule in RULES or rules[proof.rule].then[1] == "owl_sameAs"
        assert follows(proof, (record, "rdf_type", "owl_Nothing")) or values_differ and (
            _two_values([statements[i] for i in proof.records])), f"no contradiction: {proof}"


def _matches(rule: Rule, premises: Sequence[tuple]) -> Iterator[dict[int, Any]]:
    """What the variables stand for if the premises, in this order, are what the rule asks for."""
    bound: dict[int, Any] = {}
    if len(premises) != len(rule.when):
        return
    for (subject, predicate, target), premise in zip(rule.when, premises):
        if predicate != premise[1]:
            return
        for term, actual in ((subject, premise[0]), (target, _end(premise))):
            wanted = bound.setdefault(term, actual) if isinstance(term, int) else (
                measure(term) if isinstance(term, tuple) else term)
            if wanted != actual:
                return
    for comparison, left, right in rule.tests:
        a = bound[left]
        if comparison == "IN":
            passed = a in [measure(one) if isinstance(one, tuple) else one for one in right]
        else:
            b = bound[right] if isinstance(right, int) else (
                measure(right) if isinstance(right, tuple) else right)
            passed = {"=": a == b, "!=": a != b}.get(comparison)
            if passed is None:
                passed = a[0] == b[0] and {"<": a[1] < b[1], "<=": a[1] <= b[1],
                                           ">": a[1] > b[1], ">=": a[1] >= b[1]}[comparison]
        if not passed:
            return
    yield bound


def _end(statement: tuple) -> Any:
    return statement[2] if len(statement) == 3 else measure(statement[2:])


def _filled(pattern: tuple, bound: dict[int, Any]) -> tuple:
    return tuple(bound[term] if isinstance(term, int) else term for term in pattern)


def _two_values(premises: Sequence[tuple]) -> bool:
    found = [premise for premise in premises if len(premise) == 5]
    return len(found) == 2 and found[0][:2] == found[1][:2] and (
        measure(found[0][2:]) != measure(found[1][2:]))


def _climb(term: str, definitions: Sequence[Fact], kinds: Sequence[str]) -> str | None:
    """Where "kind of" steps lead from a term. Same meaning works in both directions."""
    for start, predicate, end in definitions:
        if predicate not in kinds:
            return None
        if start == term:
            term = end
        elif end == term and predicate.startswith("owl_equivalent"):
            term = start
        else:
            return None
    return term


LINKS = ("rdfs_subPropertyOf", "owl_equivalentProperty")
CLASSES = ("rdfs_subClassOf", "owl_equivalentClass")


def _wider(premises: list[tuple], definitions: list[Fact]) -> set:
    (subject, predicate, target), = premises
    if predicate == "rdf_type":
        return {(subject, predicate, _climb(target, definitions, CLASSES))}
    return {(subject, _climb(predicate, definitions, LINKS), target)}


def _class_at(side: str, end: int) -> Any:
    def conclude(premises: list[tuple], definitions: list[Fact]) -> set:
        premise, = premises
        split = next(i for i, (_, predicate, _) in enumerate(definitions) if predicate == side)
        wider = _climb(premise[1], definitions[:split], LINKS)
        start, _, kind = definitions[split]
        assert wider == start
        return {(premise[end], "rdf_type", _climb(kind, definitions[split + 1:], CLASSES))}
    return conclude


def _chain(premises: list[tuple], definitions: list[Fact]) -> set:
    (summary, predicate, step), = definitions
    assert predicate == "procyon_chainOf" and 2 <= len(premises) <= 4
    assert all(link == step for _, link, _ in premises)
    assert all(a[2] == b[0] for a, b in zip(premises, premises[1:]))
    return {(premises[0][0], summary, premises[-1][2])}


def _inverse(premises: list[tuple], definitions: list[Fact]) -> set:
    (subject, predicate, target), = premises
    (one, stated, other), = definitions
    assert stated == "owl_inverseOf"
    return ({(target, other, subject)} if predicate == one else set()) | (
        {(target, one, subject)} if predicate == other else set())


def _symmetric(premises: list[tuple], definitions: list[Fact]) -> set:
    (subject, predicate, target), = premises
    assert definitions == [(predicate, "rdf_type", "owl_SymmetricProperty")]
    return {(target, predicate, subject)}


def _transitive(premises: list[tuple], definitions: list[Fact]) -> set:
    first, second = premises
    assert definitions == [(first[1], "rdf_type", "owl_TransitiveProperty")]
    assert first[1] == second[1] and first[2] == second[0]
    return {(first[0], first[1], second[2])}


def _functional(premises: list[tuple], definitions: list[Fact]) -> set:
    first, second = premises
    assert definitions == [(first[1], "rdf_type", "owl_FunctionalProperty")]
    assert first[:2] == second[:2]
    return {(first[2], "owl_sameAs", second[2])}


def _inverse_functional(premises: list[tuple], definitions: list[Fact]) -> set:
    first, second = premises
    assert definitions == [(first[1], "rdf_type", "owl_InverseFunctionalProperty")]
    assert first[1] == second[1] and _end(first) == _end(second)
    return {(first[0], "owl_sameAs", second[0])}


def _same(premises: list[tuple], definitions: list[Fact]) -> set:
    assert not definitions and all(link == "owl_sameAs" for _, link, _ in premises)
    if len(premises) == 1:
        return {(premises[0][2], "owl_sameAs", premises[0][0])}
    first, second = premises
    return {(first[0], "owl_sameAs", second[2])} if first[2] == second[0] else set()


def _contradiction(premises: list[tuple], definitions: list[Fact]) -> set:
    record = premises[0][0]
    links = {(premise[0], premise[1], _end(premise)) for premise in premises}
    kinds = {end for _, link, end in links if link == "rdf_type"}
    if not definitions:
        same, different = premises
        wrong = same[1] == "owl_sameAs" and different[1] == "owl_differentFrom" and (
            {same[0], same[2]} == {different[0], different[2]})
    else:
        (one, stated, other), = definitions
        wrong = {
            "owl_disjointWith": kinds == {one, other},
            "owl_propertyDisjointWith": len({(a, b) for a, _, b in links}) == 1
            and {link for _, link, _ in links} == {one, other},
            "owl_AsymmetricProperty": len(premises) == 2 and all(
                (b, link, a) in links and link == one for a, link, b in links),
            "owl_IrreflexiveProperty": all(a == b and link == one for a, link, b in links),
        }.get(other if stated == "rdf_type" else stated, False)
    return {(record, "rdf_type", "owl_Nothing")} if wrong else set()


STANDARD: dict[str, Any] = {
    "rule_subproperty": _wider, "rule_subclass": _wider, "rule_equivalent": _wider,
    "rule_domain": _class_at("rdfs_domain", 0), "rule_range": _class_at("rdfs_range", 2),
    "rule_attribute": _class_at("rdfs_domain", 0), "rule_chain": _chain,
    "rule_inverse": _inverse, "rule_symmetric": _symmetric, "rule_transitive": _transitive,
    "rule_functional": _functional, "rule_inversefunctional": _inverse_functional,
    "rule_same": _same, "rule_contradictions": _contradiction,
}
