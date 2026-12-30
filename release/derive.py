"""Draw every conclusion that rules with conditions lead to, each with its shortest explanation."""

from collections import Counter, defaultdict
from collections.abc import Callable, Collection, Iterable, Iterator, Sequence
from contextlib import contextmanager
import gc
from itertools import chain
from typing import Any, NamedTuple

from .rules import Pattern, Rule, measure, passes
from .terms import NOTHING, RULES, SAME, TRANSITIVE, TYPE

MOST_STEPS = 100
# What one record graph may lead to. Beyond that a release stops instead of filling the memory.
MOST_CONCLUSIONS = 5_000_000
MOST_TRIED = 50_000_000
# These rules take all "kind of" steps at once, so none can go on from where another one ended.
COMPLETE = frozenset(("rule_subproperty", "rule_subclass", "rule_domain", "rule_range",
                      "rule_equivalent", "rule_attribute"))

Fact = tuple[str, str, str]
# Subject, predicate, value, datatype, language.
Value = tuple[str, str, str, str, str]
Statement = Fact | Value
Path = tuple[int, ...]
# A conclusion, the rule behind it, its premises, and the positions of its definitions.
Candidate = tuple[Fact, str, tuple[Statement, ...], Path]


class Proof(NamedTuple):
    rule: str
    # The statements about records behind it, in reading order. They are numbered through: first
    # the recorded facts, then the values, then the conclusions in identifier order.
    records: tuple[Any, ...]
    # Positions in the ontology's facts.
    ontology: Path
    # The size of the whole explanation: one, and the steps of every premise that is a conclusion.
    steps: int = 1


class TooMany(Exception):
    """The conclusions get out of hand. `rule` is the one behind most of them."""

    def __init__(self, what: str, rule: str) -> None:
        super().__init__(what)
        self.rule = rule


@contextmanager
def uncollected() -> Iterator[None]:
    """Pause Python's search for circles. There are none among the millions of tuples made here,
    and looking for them would take a third of the time."""
    collects = gc.isenabled()
    gc.disable()
    try:
        yield
    finally:
        if collects:
            gc.enable()


class _Plan:
    """A rule, prepared for matching."""

    def __init__(self, rule: Rule) -> None:
        def ready(term: Any) -> Any:
            return measure(term) if isinstance(term, tuple) else term

        self.rule = rule
        self.when: list[Pattern] = [
            (subject, predicate, ready(target)) for subject, predicate, target in rule.when]
        self.tests = [(name, left, frozenset(map(ready, right)) if name == "IN" else ready(right))
                      for name, left, right in rule.tests]
        # The few things that a variable may stand for, where a test lists them.
        self.choices = {left: right for name, left, right in self.tests if name == "IN"}
        # Statements about one class are a kind of their own, as most classes have few records.
        self.kinds: list[Any] = [
            (TYPE, target) if predicate == TYPE and isinstance(target, str) else predicate
            for _, predicate, target in self.when]
        if rule.key == "rule_transitive":
            # The first link must not be a sum itself. Otherwise the same row of links would be
            # added up in every possible way, and its explanation would jump back and forth.
            self.kinds[0] = (TRANSITIVE, self.kinds[0])
        self.blank: list[Any] = [None] * (1 + max(
            (term for pattern in self.when for term in pattern if isinstance(term, int)),
            default=-1))


class _Known:
    """What is settled, arranged for the patterns that look for it."""

    def __init__(self, settled: Sequence[Collection[Fact]], plans: Sequence[_Plan]) -> None:
        self._settled = settled
        self._predicates = {predicate for plan in plans for _, predicate, _ in plan.when}
        # Statements by kind, and the same by what they start from and by what they lead to.
        self.all: dict[Any, list[Statement]] = {}
        self._from: dict[Any, dict[Any, list[Statement]]] = {}
        self._to: dict[Any, dict[Any, list[Statement]]] = {}
        self._measured: dict[Statement, tuple[str, Any]] = {}
        self._tried = 0
        for plan in plans:
            for (subject, _, target), kind in zip(plan.when, plan.kinds):
                self.all[kind] = []
                for term, table in ((subject, self._from), (target, self._to)):
                    if len(plan.when) > 1 or not isinstance(term, int) or term in plan.choices:
                        table[kind] = {}

    def add(self, statement: Statement, is_sum: bool = False) -> None:
        predicate = statement[1]
        if predicate not in self._predicates:
            return
        end: Any = statement[2]
        if len(statement) == 5:
            end = self._measured[statement] = measure(statement[2:])
        kinds: list[Any] = [predicate]
        if predicate == TYPE:
            kinds.append((TYPE, end))
        elif not is_sum:
            kinds.append((TRANSITIVE, predicate))
        for kind in kinds:
            if kind in self.all:
                self.all[kind].append(statement)
                if kind in self._from:
                    self._from[kind].setdefault(statement[0], []).append(statement)
                if kind in self._to:
                    self._to[kind].setdefault(end, []).append(statement)

    def in_open_groups(self, links: Sequence[Statement]) -> list[Statement]:
        """Those "same as" links whose group still lacks some. In a group where all are linked
        with each other, there is nothing left to add up, and trying takes very long."""
        links_from, links_to = self._from[SAME], self._to[SAME]
        is_open: dict[Any, bool] = {}
        for start, *_ in links:
            if start in is_open:
                continue
            group, queue, count = {start}, [start], 0
            while queue:
                record = queue.pop()
                away, back = links_from.get(record, ()), links_to.get(record, ())
                count += len(away)
                others = {link[2] for link in away} | {link[0] for link in back}
                queue += others - group
                group |= others
            is_open.update(dict.fromkeys(group, count < len(group) * (len(group) - 1)))
        return [link for link in links if is_open[link[0]]]

    def matches(self, plan: _Plan, fresh: Sequence[Sequence[Statement]] | None = None,
                ) -> Iterator[tuple[list[Any], tuple[Statement, ...]]]:
        """What the variables stand for in each match, and the statements that match.

        `fresh` holds the new statements for each pattern, and every match with one of them is
        found. If there are fewer of all statements for one of the patterns, it is quicker to
        start from those, and older matches come up again.
        """
        places = range(len(plan.when))
        premises: list[Any] = [None] * len(plan.when)
        if not plan.when:
            yield [], ()
        elif fresh is None or min(len(self._rows(plan, i, plan.blank)) for i in places) <= sum(
                map(len, fresh)):
            yield from self._join(plan, places, plan.blank, premises)
        else:
            for i in places:
                yield from self._match(plan, i, fresh[i], places, plan.blank, premises)

    def _join(self, plan: _Plan, places: Sequence[int], bound: list[Any], premises: list[Any],
              ) -> Iterator[tuple[list[Any], tuple[Statement, ...]]]:
        """Complete a match, always going on with the pattern that has the fewest candidates."""
        i, rows = min(((i, self._rows(plan, i, bound)) for i in places),
                      key=lambda option: len(option[1]))
        self._tried += len(rows)
        if self._tried > MOST_TRIED:
            raise TooMany(f"more than {MOST_TRIED:,} combinations of facts to try", plan.rule.key)
        yield from self._match(plan, i, rows, places, bound, premises)

    def _match(self, plan: _Plan, i: int, rows: Iterable[Statement], places: Iterable[int],
               bound: list[Any], premises: list[Any],
               ) -> Iterator[tuple[list[Any], tuple[Statement, ...]]]:
        """Try each of these statements for one pattern, and go on with the others."""
        others = [j for j in places if j != i]
        for row in rows:
            more = self._bind(plan.when[i], row, bound)
            if more is None:
                continue
            premises[i] = row
            if others:
                yield from self._join(plan, others, more, premises)
            elif all(passes(name, more[left], more[right] if isinstance(right, int) else right)
                     for name, left, right in plan.tests):
                yield more, tuple(premises)

    def _rows(self, plan: _Plan, i: int, bound: list[Any]) -> Sequence[Statement]:
        """Statements that may match a pattern, given what its variables stand for so far."""
        (subject, predicate, target), kind = plan.when[i], plan.kinds[i]
        start = bound[subject] if isinstance(subject, int) else subject
        end = bound[target] if isinstance(target, int) else target
        if isinstance(start, str) and isinstance(end, str):
            fact = (start, predicate, end)
            return (fact,) if any(fact in facts for facts in self._settled) else ()
        if start is not None:
            return self._from[kind].get(start, ())
        if end is not None:
            return self._to[kind].get(end, ())
        for term, table in ((subject, self._from), (target, self._to)):
            if term in plan.choices:
                return [row for choice in plan.choices[term]
                        for row in table[kind].get(choice, ())]
        return self.all[kind]

    def _bind(self, pattern: Pattern, row: Statement, bound: list[Any]) -> list[Any] | None:
        """What the variables stand for if this statement matches, or nothing if it doesn't."""
        end = row[2] if len(row) == 3 else self._measured[row]
        for term, found in ((pattern[0], row[0]), (pattern[2], end)):
            if not isinstance(term, int):
                if term != found:
                    return None
            elif bound[term] is None:
                bound = [*bound[:term], found, *bound[term + 1:]]
            elif bound[term] != found:
                return None
        return bound


class Derivation:
    """Settles conclusions in order of their steps, so each gets the explanation with the fewest.

    A conclusion always has more steps than any of its premises. So when those with n steps are
    settled, nothing found later could explain one of them better, and no proof is circular.
    """

    def __init__(self, records: Sequence[Fact], values: Sequence[Value], ontology: Sequence[Fact],
                 rules: Iterable[Rule], direct: Callable[[Sequence[Fact]], Iterable[Candidate]],
                 values_clash: bool) -> None:
        self._records, self._values, self._ontology = records, values, ontology
        # Whether it is a contradiction if two different values would have to be the same.
        self._values_clash = values_clash
        # What follows from a fact by the rules that need no other.
        self._direct = direct
        plans = [_Plan(rule) for rule in rules]
        # A contradiction leads to nothing else, so those rules can wait until the end.
        self._plans = [plan for plan in plans if plan.rule.then[2] != NOTHING]
        self._checks = [plan for plan in plans if plan.rule.then[2] == NOTHING]
        own = sorted({plan.rule.key for plan in plans}.difference(RULES))
        self._precedence = {key: i for i, key in enumerate([*RULES, *own])}
        self._recorded = {fact: i for i, fact in enumerate(records)}
        # Until the end, proofs hold their premises as statements instead of numbers.
        self._proofs: dict[Fact, Proof] = {}
        self._known = _Known((self._recorded, self._proofs), plans)
        self._waiting: dict[Fact, tuple[tuple, Proof]] = {}
        self._by_steps: dict[int, list[Fact]] = defaultdict(list)
        self._too_long: set[Fact] = set()
        self._clashes: dict[tuple[str, str, Path], tuple[tuple, Proof]] = {}
        self._seen: Counter[Any] = Counter()

    def run(self, first: dict[Fact, Proof], more: Iterable[Candidate]) -> None:
        """`first` follows from recorded facts by the rules that come before all others."""
        for statement in chain(self._records, self._values):
            self._known.add(statement)
        self._proofs.update(first)
        for candidate in more:
            self._offer(*candidate)
        for plan in self._plans:
            if not plan.when:
                self._conclude(plan, [], ())
        self._apply_rules()
        self._settle(list(first))
        while self._by_steps:
            steps = min(self._by_steps)
            facts = [fact for fact in self._by_steps.pop(steps) if fact not in self._proofs]
            for fact in facts:
                self._proofs[fact] = self._waiting.pop(fact)[1]
            self._settle(facts)
        for plan in self._checks:
            for bound, premises in self._known.matches(plan):
                self._conclude(plan, bound, premises)

    def _settle(self, facts: Sequence[Fact]) -> None:
        """Draw conclusions from these new facts, together with all that is known already."""
        for fact in facts:
            self._known.add(fact, self._proofs[fact].rule == "rule_transitive")
        for candidate in self._direct(
                [fact for fact in facts if self._proofs[fact].rule not in COMPLETE]):
            self._offer(*candidate)
        self._apply_rules()

    def _apply_rules(self) -> None:
        fresh = {kind: rows[self._seen[kind]:] for kind, rows in self._known.all.items()
                 if len(rows) > self._seen[kind]}
        self._seen = Counter({kind: len(rows) for kind, rows in self._known.all.items()})
        for plan in self._plans:
            new = [fresh.get(kind, ()) for kind in plan.kinds]
            if plan.rule.key == "rule_same" and len(new) == 2:
                new = [self._known.in_open_groups(new[0])] * 2
            if any(new):
                for bound, premises in self._known.matches(plan, new):
                    self._conclude(plan, bound, premises)

    def _conclude(self, plan: _Plan, bound: list[Any], premises: tuple[Statement, ...]) -> None:
        rule = plan.rule
        subject, predicate, target = (
            bound[term] if isinstance(term, int) else term for term in rule.then)
        if isinstance(subject, tuple) and isinstance(target, tuple) and predicate == SAME:
            if self._values_clash and subject != target:
                self._clash(premises[0][0], rule, premises)
        elif isinstance(subject, tuple) or isinstance(target, tuple):
            # Only links and classes of records can follow, never anything about a value.
            return
        elif target == NOTHING:
            self._clash(subject, rule, premises)
        elif predicate != SAME or subject != target:
            self._offer((subject, predicate, target), rule.key, premises, rule.ontology)

    def _steps(self, premises: Iterable[Statement]) -> int:
        return 1 + sum(proof.steps for premise in premises
                       if (proof := self._proofs.get(premise)))  # type: ignore[arg-type]

    def _offer(self, fact: Fact, rule: str, premises: tuple[Statement, ...], path: Path) -> None:
        """Keep the best explanation so far for something that isn't settled yet."""
        if fact in self._recorded or fact in self._proofs:
            return
        steps = self._steps(premises)
        if steps > MOST_STEPS:
            self._too_long.add(fact)
            return
        rank = (steps, self._precedence[rule], len(premises) + len(path), premises,
                [self._ontology[i] for i in path])
        best = self._waiting.get(fact)
        if best is None and (len(self._proofs) + len(self._waiting) + len(self._too_long)
                             >= MOST_CONCLUSIONS):
            waiting = (proof for _, proof in self._waiting.values())
            most = Counter(proof.rule for proof in chain(self._proofs.values(), waiting))
            raise TooMany(f"more than {MOST_CONCLUSIONS:,} conclusions", most.most_common(1)[0][0])
        if best is None or rank < best[0]:
            if best is None or steps < best[0][0]:
                self._by_steps[steps].append(fact)
            self._waiting[fact] = rank, Proof(rule, premises, path, steps)

    def _clash(self, record: str, rule: Rule, premises: tuple[Statement, ...]) -> None:
        """One contradiction for each record and rule is enough, always the same one."""
        rank = (self._steps(premises), premises)
        place = (record, rule.key, rule.ontology)
        if place not in self._clashes or rank < self._clashes[place][0]:
            self._clashes[place] = rank, Proof(rule.key, premises, rule.ontology, rank[0])

    def result(self) -> tuple[dict[Fact, Proof], set[str], list[tuple[str, Proof]]]:
        """Conclusions, records about which more would follow, and records with contradictions."""
        order = sorted(self._proofs)
        proofs = [self._proofs[fact] for fact in order]
        clashes = sorted((record, proof) for (record, *_), (_, proof) in self._clashes.items())
        used = {premise for proof in chain(proofs, (proof for _, proof in clashes))
                for premise in proof.records if isinstance(premise, tuple) and len(premise) == 5}
        first_value, first_conclusion = len(self._records), len(self._records) + len(self._values)
        number: dict[Any, int] = {
            value: first_value + i for i, value in enumerate(self._values) if value in used}
        number.update((fact, first_conclusion + i) for i, fact in enumerate(order))

        def numbered(proof: Proof) -> Proof:
            return Proof(proof.rule, tuple([
                premise if isinstance(premise, int)
                else self._recorded[premise] if premise in self._recorded else number[premise]
                for premise in proof.records]), proof.ontology, proof.steps)

        cut_short = {fact[0] for fact in self._too_long if fact not in self._proofs}
        return ({fact: numbered(proof) for fact, proof in zip(order, proofs)}, cut_short,
                [(record, numbered(proof)) for record, proof in clashes])
