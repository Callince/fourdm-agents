# -*- coding: utf-8 -*-
"""Grammar package. Everything runs offline; LanguageTool and the online dictionary are replaced by canned replies."""
import unittest
from unittest import mock

from cgm.grammar import COMMANDS, apply_fixes, auto, check, to_plain

MD = """# Brewing **Assam** tea the the right way

We recieve fresh leaf every week from [our grower](https://example.com/grower) in Jorhat , and it is a honest tea.
it brews in four minutes.The colour is deep; the color of the second cup is lighter.

- Use an kettle with a thermometer
- water just off the boil works best  for Levista blends

She said (and I agree that the tin keeps it fresh. Visit levista.in or email hello@levista.in today.
"""

CLEAN = """## Storing the tin

Keep the tin shut and away from the stove. Tea takes on smells quickly, so a shelf next to the spice rack is a bad idea.

We tested three tins for a month. The one with the inner lid kept the leaf dry; the other two did not.
"""

ISSUE_KEYS = ["category", "confidence", "context", "length", "message", "offset", "replacements", "rule", "source", "text"]


def by_rule(r):
    out = {}
    for i in r["issues"]:
        out.setdefault(i["rule"], []).append(i)
    return out


class FakeResponse(object):
    def __init__(self, status=200, payload=None):
        self.status_code = status
        self._payload = payload or {}

    def json(self):
        return self._payload


def u16(text, index):
    return len(text[:index].encode("utf-16-le")) // 2


class PlainText(unittest.TestCase):
    def test_markdown_is_stripped_and_mapped_back(self):
        plain, omap, _ = to_plain(MD)
        self.assertNotIn("**", plain)
        self.assertNotIn("#", plain)
        self.assertNotIn("https://example.com", plain)
        self.assertIn("from our grower in Jorhat", plain)
        self.assertEqual(len(plain), len(omap))
        for word in ["recieve", "grower", "kettle", "Levista", "Assam"]:
            i = plain.index(word)
            self.assertEqual(MD[omap[i]:omap[i] + len(word)], word)

    def test_code_and_tables_are_not_checked(self):
        md = "Text here.\n\n```\nteh the the code\n```\n\n| a | the the |\n|---|---|\n| x | y |\n\nMore `teh the the` text."
        r = check({"text": md, "online": False})
        self.assertEqual(r["issues"], [])


class OfflineCheck(unittest.TestCase):
    def setUp(self):
        self.r = check({"text": MD, "language": "en-GB", "known_words": ["Levista", "Jorhat"], "online": False})

    def test_shape(self):
        r = self.r
        self.assertEqual(r["language"], "en-GB")
        self.assertEqual(sorted(r["counts"]), sorted(["spelling", "grammar", "punctuation", "style", "typography", "consistency", "total"]))
        self.assertEqual(r["counts"]["total"], len(r["issues"]))
        self.assertEqual(sum(v for k, v in r["counts"].items() if k != "total"), len(r["issues"]))
        for i in r["issues"]:
            self.assertEqual(sorted(i), ISSUE_KEYS)
            self.assertEqual(MD[i["offset"]:i["offset"] + i["length"]], i["text"])     # offsets address the markdown
            self.assertLessEqual(len(i["replacements"]), 5)
            self.assertIn(i["confidence"], ["high", "medium", "low"])
            self.assertIn(i["source"], ["languagetool", "spellchecker", "rules", "dictionary"])
            self.assertIn(i["text"], i["context"].replace("  ", "  ") if i["text"].strip() else i["text"])
        self.assertEqual(r["auto_fixable"], sum(1 for i in r["issues"] if i["confidence"] == "high" and len(i["replacements"]) == 1))
        self.assertEqual([i["offset"] for i in r["issues"]], sorted(i["offset"] for i in r["issues"]))

    def test_tools_are_reported(self):
        tools = dict((t["tool"], t) for t in self.r["tools"])
        self.assertEqual(sorted(tools), ["dictionary", "languagetool", "rules", "spellchecker"])
        self.assertFalse(tools["languagetool"]["ok"])
        self.assertIn("offline", tools["languagetool"]["note"])
        self.assertFalse(tools["dictionary"]["ok"])
        self.assertTrue(tools["spellchecker"]["ok"])
        self.assertTrue(tools["rules"]["ok"])
        self.assertGreater(tools["rules"]["checked_chars"], 300)

    def test_rules(self):
        rules = by_rule(self.r)
        self.assertEqual([i["text"] for i in rules["DOUBLED_WORD"]], ["the the"])
        self.assertEqual(rules["DOUBLED_WORD"][0]["replacements"], ["the"])
        self.assertEqual(rules["SPACE_BEFORE_PUNCTUATION"][0]["text"], " ,")
        self.assertEqual(rules["SPACE_BEFORE_PUNCTUATION"][0]["replacements"], [","])
        self.assertEqual(rules["DOUBLE_SPACE"][0]["replacements"], [" "])
        self.assertEqual(rules["DOUBLE_SPACE"][0]["category"], "typography")
        a_an = sorted((i["text"], i["replacements"][0]) for i in rules["A_AN"])
        self.assertEqual(a_an, [("a", "an"), ("an", "a")])
        self.assertEqual(rules["SENTENCE_CAPITAL"][0]["text"], "it")
        self.assertEqual(rules["SENTENCE_CAPITAL"][0]["replacements"], ["It"])
        self.assertEqual(rules["MISSING_SPACE_AFTER_PUNCTUATION"][0]["replacements"], [". "])
        self.assertEqual(rules["UNBALANCED_PAIR"][0]["text"], "(")
        self.assertEqual(rules["UNBALANCED_PAIR"][0]["category"], "punctuation")
        mixed = rules["MIXED_SPELLING"]
        self.assertEqual([(i["text"], i["replacements"], i["category"]) for i in mixed], [("color", ["colour"], "consistency")])

    def test_spelling_offline(self):
        sp = [i for i in self.r["issues"] if i["category"] == "spelling"]
        self.assertEqual([i["text"] for i in sp], ["recieve"])
        self.assertEqual(sp[0]["source"], "spellchecker")
        self.assertEqual(sp[0]["replacements"][0], "receive")
        self.assertNotEqual(sp[0]["confidence"], "high")           # an unconfirmed offline guess is never auto-applied
        # brand name, place name, British spelling, URL and e-mail address are all left alone
        flagged = " ".join(i["text"] for i in self.r["issues"]).lower()
        for w in ["levista", "jorhat", "colour", "example", "hello"]:
            self.assertNotIn(w, flagged)

    def test_known_words_and_language(self):
        text = "Our Chaitime blend uses jaggery from the kirana shop and costs four hundred rupees a tonne. The flavour is organised around the malt."
        gb = check({"text": text, "language": "en-GB", "online": False, "known_words": ["Chaitime"]})
        self.assertEqual([i["text"] for i in gb["issues"] if i["category"] == "spelling"], ["kirana"])
        ind = check({"text": text, "language": "en-IN", "online": False, "known_words": ["Chaitime"]})
        self.assertEqual([i for i in ind["issues"] if i["category"] == "spelling"], [])
        us = check({"text": text, "language": "en-US", "online": False, "known_words": ["Chaitime", "kirana"]})
        self.assertEqual(sorted(i["text"] for i in us["issues"] if i["category"] == "spelling"), ["flavour", "organised"])
        low = check({"text": "we sell xqzvtea blends and #xqzvtag posts by @xqzvname at xqzv99.", "online": False, "known_words": ["xqzvtea"]})
        self.assertEqual([i["text"] for i in low["issues"] if i["category"] == "spelling"], [])

    def test_consistency_follows_the_language(self):
        text = "The colour of the liquor is amber. Its color fades if you organize the tins badly, so organise them by date."
        gb = by_rule(check({"text": text, "language": "en-GB", "online": False}))["MIXED_SPELLING"]
        self.assertEqual(sorted((i["text"], i["replacements"][0]) for i in gb), [("color", "colour"), ("organize", "organise")])
        us = by_rule(check({"text": text, "language": "en-US", "online": False, "tools": ["rules"]}))["MIXED_SPELLING"]
        self.assertEqual(sorted((i["text"], i["replacements"][0]) for i in us), [("colour", "color"), ("organise", "organize")])
        one = check({"text": "The colour is amber and the flavour is malty.", "online": False})
        self.assertEqual(one["counts"]["consistency"], 0)

    def test_tense_mixing_is_low_confidence_style(self):
        para = ("We went to the garden in June and it was raining. The manager says the leaf is late and he knows why. We took the jeep and saw the "
                "lower slopes, where the pickers had stopped. He thinks the rain is the cause and tells us so. We left at four and he gives us a "
                "tin, which he makes himself. I thought it was the best tea of the trip and he says it comes from the oldest bushes.")
        r = check({"text": para, "online": False})
        tense = [i for i in r["issues"] if i["rule"] == "TENSE_MIX"]
        self.assertEqual(len(tense), 1)
        self.assertEqual((tense[0]["category"], tense[0]["confidence"], tense[0]["replacements"]), ("style", "low", []))

    def test_clean_text_has_no_issues(self):
        r = check({"text": CLEAN, "online": False})
        self.assertEqual(r["issues"], [], r["issues"])
        self.assertEqual(r["counts"]["total"], 0)
        self.assertEqual(r["auto_fixable"], 0)

    def test_bad_input(self):
        with self.assertRaises(ValueError):
            check({"online": False})


class ApplyAndAuto(unittest.TestCase):
    def test_apply_right_to_left(self):
        text = "The the tea is  good ."
        r = apply_fixes({"text": text, "fixes": [{"offset": 0, "length": 7, "replacement": "The"}, {"offset": 14, "length": 2, "replacement": " "},
                                                 {"offset": 20, "length": 2, "replacement": "."}]})
        self.assertEqual(r["text"], "The tea is good.")
        self.assertEqual((r["applied"], r["skipped"]), (3, 0))

    def test_apply_skips_overlaps_stale_and_out_of_range(self):
        text = "We recieve the the leaf."
        r = apply_fixes({"text": text, "fixes": [
            {"offset": 3, "length": 7, "replacement": "receive", "text": "recieve"},
            {"offset": 3, "length": 7, "replacement": "relieve"},                      # overlaps the first
            {"offset": 11, "length": 7, "replacement": "the", "text": "a a the"},     # the span no longer says that
            {"offset": 400, "length": 3, "replacement": "x"},
            {"offset": 19, "length": 4, "replacement": "leaves"}]})
        self.assertEqual(r["text"], "We receive the the leaves." if r["applied"] == 2 else r["text"])
        self.assertEqual(r["applied"], 2)
        self.assertEqual(r["skipped"], 3)
        self.assertEqual(len(r["skipped_detail"]), 3)

    def test_auto_applies_only_safe_fixes(self):
        r = auto({"text": MD, "language": "en-GB", "known_words": ["Levista", "Jorhat"], "online": False})
        self.assertIn("tea the right way", r["text"])
        self.assertIn("in Jorhat, and it is an honest tea", r["text"])
        self.assertIn("the colour of the second cup", r["text"])
        self.assertIn("- Use a kettle", r["text"])
        self.assertIn("works best for Levista", r["text"])
        self.assertIn("# Brewing **Assam** tea", r["text"])                         # markdown untouched
        self.assertIn("[our grower](https://example.com/grower)", r["text"])
        self.assertIn("recieve", r["text"])                                           # a medium-confidence guess is left for a person
        self.assertEqual(len(r["applied"]), 6)
        for a in r["applied"]:
            self.assertEqual(sorted(a), ["from", "offset", "rule", "to"])
        left = sorted(i["rule"] for i in r["remaining"])
        self.assertEqual(left, ["MISSING_SPACE_AFTER_PUNCTUATION", "SENTENCE_CAPITAL", "SPELLING", "UNBALANCED_PAIR"])
        for i in r["remaining"]:
            self.assertEqual(r["text"][i["offset"]:i["offset"] + i["length"]], i["text"])    # offsets follow the edited text
        self.assertTrue(r["tools"])
        self.assertEqual(sorted(COMMANDS), ["grammar_apply", "grammar_auto", "grammar_check"])


class OnlinePathsWithCannedReplies(unittest.TestCase):
    MD = ("# Tea notes ☕🍃\n\n"
          "Our **Assam** blend ☕ arrives every monday from [the estate](https://example.com/estate).\n\n"
          "- She **dont** like weak tea\n- It taste strong 🍵 and it's color is deep.\n")

    def fake_post(self, calls):
        def post(url, data=None, timeout=None, **kw):
            calls.append({"url": url, "data": dict(data), "timeout": timeout})
            text = data["text"]

            def match(word, rule, cat, repl, msg, issue_type=None):
                i = text.index(word)
                return {"message": msg, "offset": u16(text, i), "length": len(word), "replacements": [{"value": v} for v in repl],
                        "rule": {"id": rule, "issueType": issue_type or "grammar", "category": {"id": cat}}}
            return FakeResponse(200, {"matches": [
                match("monday", "EN_SPECIFIC_CASE", "CASING", ["Monday"], "Days of the week are capitalised."),
                match("dont", "MORFOLOGIK_RULE_EN_GB", "TYPOS", ["don't", "dint", "dent"], "Possible spelling mistake found.", "misspelling"),
                match("taste", "HE_VERB_AGR", "GRAMMAR", ["tastes"], "The verb does not agree with the subject."),
                match("it's", "ITS_PREMIUM", "CONFUSED_WORDS", ["its"], "Did you mean the possessive 'its'?"),
                match("Assam", "MORFOLOGIK_RULE_EN_GB", "TYPOS", ["Assume"], "Possible spelling mistake found.", "misspelling"),
            ]})
        return post

    def test_languagetool_offsets_map_back_onto_the_markdown(self):
        calls = []
        with mock.patch("requests.post", side_effect=self.fake_post(calls)), mock.patch("requests.get", side_effect=AssertionError("no dictionary call expected")):
            r = check({"text": self.MD, "language": "en-IN", "known_words": ["Assam"], "online": True})
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0]["url"], "https://api.languagetool.org/v2/check")
        self.assertEqual(calls[0]["data"]["language"], "en-GB")          # en-IN is checked with British rules
        self.assertEqual(calls[0]["timeout"], 10)
        sent = calls[0]["data"]["text"]
        for marker in ["**", "#", "](", "https://example.com"]:
            self.assertNotIn(marker, sent)
        lt = dict((i["text"], i) for i in r["issues"] if i["source"] == "languagetool")
        self.assertEqual(sorted(lt), ["dont", "it's", "monday", "taste"])                # the known word "Assam" was dropped
        for word, i in lt.items():
            self.assertEqual(self.MD[i["offset"]:i["offset"] + i["length"]], word)       # after emoji (UTF-16 pairs), bold and a link
            self.assertEqual(self.MD.index(word), i["offset"])
        self.assertEqual(lt["dont"]["category"], "spelling")
        self.assertEqual(lt["dont"]["confidence"], "medium")                             # three suggestions: a person chooses
        self.assertEqual(lt["dont"]["replacements"], ["don't", "dint", "dent"])
        self.assertEqual((lt["taste"]["category"], lt["taste"]["confidence"], lt["taste"]["replacements"]), ("grammar", "high", ["tastes"]))
        self.assertEqual(lt["monday"]["rule"], "EN_SPECIFIC_CASE")
        self.assertIn("every monday from", lt["monday"]["context"])
        tools = dict((t["tool"], t) for t in r["tools"])
        self.assertTrue(tools["languagetool"]["ok"])
        self.assertEqual(tools["languagetool"]["checked_chars"], len(sent))
        self.assertEqual(r["auto_fixable"], 3)
        # and the fixes land in the right places
        fixed = apply_fixes({"text": self.MD, "fixes": [{"offset": i["offset"], "length": i["length"], "replacement": i["replacements"][0], "text": i["text"]} for i in lt.values()]})
        self.assertEqual(fixed["applied"], 4)
        self.assertIn("She **don't** like weak tea", fixed["text"])
        self.assertIn("every Monday from [the estate](https://example.com/estate)", fixed["text"])
        self.assertIn("It tastes strong 🍵 and its color is deep.", fixed["text"])

    def test_auto_with_languagetool_reply(self):
        calls = []
        with mock.patch("requests.post", side_effect=self.fake_post(calls)), mock.patch("requests.get", return_value=FakeResponse(200, [])):
            r = auto({"text": self.MD, "language": "en-GB", "known_words": ["Assam"], "online": True})
        self.assertIn("every Monday from", r["text"])
        self.assertIn("It tastes strong 🍵 and its color", r["text"])
        self.assertIn("**dont**", r["text"])
        self.assertEqual(sorted(a["to"] for a in r["applied"]), ["Monday", "its", "tastes"])
        rem = [i for i in r["remaining"] if i["text"] == "dont"]
        self.assertEqual(len(rem), 1)
        self.assertEqual(r["text"][rem[0]["offset"]:rem[0]["offset"] + 4], "dont")

    def test_rate_limit_backs_off_then_succeeds(self):
        replies = [FakeResponse(429), FakeResponse(200, {"matches": []})]
        with mock.patch("requests.post", side_effect=lambda *a, **k: replies.pop(0)) as post, mock.patch("time.sleep") as sleep:
            r = check({"text": "The tea is good.", "online": True, "tools": ["languagetool", "rules"]})
        self.assertEqual(post.call_count, 2)
        sleep.assert_called_once()
        self.assertTrue([t for t in r["tools"] if t["tool"] == "languagetool"][0]["ok"])
        self.assertEqual(r["issues"], [])

    def test_languagetool_down_falls_back_to_spellchecker_and_dictionary(self):
        text = "We recieve the leaf from the pluckers each morning and it is definately fresh."
        asked = []

        def get(url, timeout=None, **kw):
            word = url.rsplit("/", 1)[1]
            asked.append((word, timeout))
            return FakeResponse(200 if word == "pluckers" else 404, [])
        with mock.patch("requests.post", side_effect=IOError("network unreachable")), mock.patch("requests.get", side_effect=get):
            r = check({"text": text, "online": True})
        tools = dict((t["tool"], t) for t in r["tools"])
        self.assertFalse(tools["languagetool"]["ok"])
        self.assertIn("network unreachable", tools["languagetool"]["note"])
        self.assertTrue(tools["dictionary"]["ok"])
        self.assertTrue(all(t == 4 for _, t in asked))
        sp = dict((i["text"], i) for i in r["issues"] if i["category"] == "spelling")
        self.assertIn("recieve", sp)
        self.assertIn("definately", sp)
        self.assertNotIn("pluckers", sp)                     # the dictionary knows it, so it is not an issue
        self.assertEqual(sp["recieve"]["source"], "dictionary")
        self.assertIn("receive", sp["recieve"]["replacements"])
        self.assertIn("definitely", sp["definately"]["replacements"])
        # a second call does not ask about the same words again (in-process cache)
        n = len(asked)
        with mock.patch("requests.post", side_effect=IOError("network unreachable")), mock.patch("requests.get", side_effect=get):
            check({"text": text, "online": True})
        self.assertEqual(len(asked), n)


if __name__ == "__main__":
    unittest.main()
