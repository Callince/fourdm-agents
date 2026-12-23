# -*- coding: utf-8 -*-
"""AI check gate: honest human prose passes, machine prose fails, and every signal family has an example. No network."""
import time
import unittest

from cgm.aigate import COMMANDS, rules, scan, scan_many
from cgm.textstats import voice_vector, md_to_text

HUMAN = """# Why our loose-leaf Assam costs more this winter

We put the price of the 250 g Assam tin up by forty rupees on Monday. Nobody likes a price rise, so here is where the money went.

The second flush was poor. Our grower near Jorhat, Mr. Baruah, picked about a third less leaf than he did in 2023 because the June rain came late and then would not stop. He still had to pay his pluckers for the full season. We agreed a higher rate per kilo in August, on the phone, in a conversation that took four minutes.

Freight went up too. A pallet from Guwahati to our packing unit in Coimbatore cost us ₹11,400 last year. It is ₹13,900 now.

What did not change is the tea. Same garden, same grade, same Tuesday roasting. If you brew it for four minutes with water just off the boil you will get the malty cup you are used to, and if you leave it for six because the doorbell rang, it will be bitter. That was always true.

Some of you have asked whether the smaller 100 g pouch is going up. It isn't. We had already printed eight thousand pouches with the old price on them and I am not paying to print them again.

Orders over ₹900 still ship free. If the new price pushes the tin out of your budget, write to me at the shop address and I will tell you honestly which of our cheaper teas comes closest. My answer will probably be the Dooars blend, which my mother prefers anyway.
"""

HUMAN_2 = """## The stall behind the bus stand

I learned to make filter coffee from a man who never measured anything. He ran a stall behind the Gandhipuram bus stand for thirty-one years and judged the decoction by its smell. When I asked him for the ratio he laughed at me.

So I measured it myself. Over two weeks I weighed what he scooped, and it came to roughly 18 grams of powder for 120 ml of water, give or take a spoon on days when the chicory smelled strong. The milk was always buffalo milk. He boiled it once in the morning and kept it just under a simmer until the stall shut at nine.

Does the exact number matter? Less than I expected. What ruined my first forty attempts at home was the water, which I poured in all at once.

Pour a little. Wait until the grounds swell, which takes about half a minute, then add the rest slowly and leave the filter alone for a quarter of an hour. That is the whole method, and it is the part nobody writes down because the people who know it have never needed to.
"""

LLM = """# Unlocking the Power of Loose-Leaf Tea: A Comprehensive Guide

In today's fast-paced world, finding a moment of calm has never been more important. Loose-leaf tea isn't just a beverage — it's a journey of discovery that elevates your daily routine. Whether you're a seasoned connoisseur or a curious beginner, this guide will help you navigate the rich tapestry of flavors that the world of tea has to offer.

Moreover, loose-leaf tea boasts a myriad of health benefits. It plays a crucial role in fostering wellness, and it's worth noting that studies show it can often help to potentially reduce stress. From robust black teas to delicate, vibrant greens, there is truly something for everyone.

The best part? Brewing the perfect cup is seamless, simple, and rewarding. By leveraging the right techniques, you can unlock the full potential of every leaf. Our meticulously curated collection is a testament to our unwavering commitment to excellence.

So, let's dive in and explore how you can take your tea experience to the next level. In conclusion, the possibilities are endless — and your perfect cup is waiting.
"""

CAPTION = """✨ Ready to transform your mornings? ✨

Our new Assam blend is here and it's a total game-changer! 🚀

✅ Bold, malty flavour
✅ Ethically sourced
✅ Ready in 3 minutes

👉 Click the link in bio to shop now. Don't miss out!

Let me know in the comments 👇 what your favourite brew is!

#tea #success #motivation #growth #morningroutine #tealover #assam #instagood #lifestyle #love #wellness
"""

GOOD_CAPTION = """The second-flush Assam is back in stock as of this morning. 120 tins, same garden near Jorhat, and the price has not moved from ₹460.

Brew it four minutes. Five if you take milk ☕

#assamtea #looseleaftea #coimbatore
"""

FLAT = """The company makes tea in a small factory near the river in Assam. The workers pick the leaves every morning before the sun gets too hot. The leaves are then carried to the shed where they are left to wither. The manager checks the moisture of the leaves with a small handheld meter. The rolling machines are started at about ten when the leaves are ready. The rolled leaves are spread on long trays to let them oxidise slowly. The colour of the leaves changes from green to a deep coppery brown. The dryers are then fired up to stop the process at the right time. The finished tea is sorted by size on a set of vibrating screens. The best grades are packed in foil sacks and sent to the auction house. The lower grades are sold to local blenders who make tea bags from them. The whole process takes about a day from the field to the packed sack."""

KEYS = ["score", "pass", "threshold", "words", "categories", "blocking", "hits", "flagged_sentences", "rhythm", "paragraphs", "headings",
        "voice_distance", "notes", "verdict"]
CATS = ["lexical", "construction", "rhythm", "structure", "punctuation", "emoji_cta", "voice"]


def terms(r, kind=None):
    return [h["term"] for h in r["hits"] if kind is None or h["kind"] == kind]


class GateCalibration(unittest.TestCase):
    def test_human_paragraphs_pass(self):
        r = scan({"text": HUMAN, "kind": "blog"})
        self.assertGreaterEqual(r["score"], 95, r["hits"])
        self.assertTrue(r["pass"])
        self.assertEqual(r["blocking"], [])
        self.assertGreaterEqual(r["words"], 230)
        self.assertGreaterEqual(r["rhythm"]["cv"], 0.55)
        self.assertIn("Passes", r["verdict"])

    def test_second_human_text_passes(self):
        r = scan({"text": HUMAN_2, "kind": "blog"})
        self.assertGreaterEqual(r["score"], 95, r["hits"])
        self.assertTrue(r["pass"], r["hits"])

    def test_raw_llm_intro_fails(self):
        r = scan({"text": LLM, "kind": "blog"})
        self.assertLess(r["score"], 70)
        self.assertFalse(r["pass"])
        self.assertTrue(r["blocking"])
        got = set(terms(r))
        for t in ["in today's", "fast-paced", "tapestry", "a myriad of", "plays a crucial role", "it's worth noting", "testament to",
                  "commitment to excellence", "let's dive in", "in conclusion", "Moreover,", "boasts", "seamless", "leverage", "the best part?",
                  "X isn't just Y — it's Z", "Whether you're A or B", "From X to Y, … opener", "hedging stack", "By doing X, you can Y",
                  "rhetorical question, answered at once", "journey (figurative)"]:
            self.assertIn(t, got)
        self.assertGreater(r["categories"]["lexical"], 20)
        self.assertGreater(r["categories"]["construction"], 5)
        self.assertGreater(r["categories"]["punctuation"], 0)      # two em-dashes in 170 words
        self.assertIn("Fails", r["verdict"])
        self.assertTrue(all(h["severity"] == 3 for h in r["blocking"]))

    def test_contract_shape(self):
        r = scan({"text": LLM, "kind": "blog"})
        for k in KEYS:
            self.assertIn(k, r)
        self.assertEqual(sorted(r["categories"]), sorted(CATS))
        self.assertIsInstance(r["score"], int)
        for k in ["n", "mean", "cv", "short", "long", "uniform_share", "same_start_runs"]:
            self.assertIn(k, r["rhythm"])
        for k in ["n", "mode", "mode_share", "uniform"]:
            self.assertIn(k, r["paragraphs"])
        for k in ["n", "parallel", "pattern"]:
            self.assertIn(k, r["headings"])
        for h in r["hits"]:
            self.assertEqual(sorted(h), ["count", "example", "fix", "kind", "severity", "term", "why"])
            self.assertIn(h["kind"], ["lexical", "construction", "rhythm", "structure", "punctuation", "emoji_cta"])
            self.assertIn(h["severity"], [1, 2, 3])
            self.assertTrue(h["why"] and h["fix"])
            self.assertLessEqual(len(h["example"]), 220)
        weights = [h["severity"] * h["count"] for h in r["hits"]]
        self.assertEqual(weights, sorted(weights, reverse=True))
        self.assertLessEqual(len(r["flagged_sentences"]), 40)
        first = r["flagged_sentences"][0]
        self.assertTrue(first["sentence"] and first["reasons"])
        self.assertTrue(any("In today's fast-paced world" in f["sentence"] for f in r["flagged_sentences"]))

    def test_long_text_is_fast_and_not_punished_for_length(self):
        long_text = "\n\n".join([HUMAN.split("\n", 1)[1]] * 8)
        t0 = time.time()
        r = scan({"text": long_text, "kind": "blog"})
        self.assertLess(time.time() - t0, 3.0)
        self.assertGreater(r["words"], 1900)
        self.assertEqual(r["categories"]["lexical"], 0)
        # one stray tell in 2,000 words costs far less than the same tell in 250
        a = scan({"text": long_text + "\n\nThe tins are robust.", "kind": "blog"})["categories"]["lexical"]
        b = scan({"text": HUMAN + "\n\nThe tins are robust.", "kind": "blog"})["categories"]["lexical"]
        self.assertLess(a, b)

    def test_empty_text(self):
        r = scan({"text": "", "kind": "blog"})
        self.assertFalse(r["pass"])
        self.assertEqual(r["words"], 0)
        self.assertIsNone(r["rhythm"]["cv"])
        with self.assertRaises(ValueError):
            scan({"kind": "blog"})


class GateLexical(unittest.TestCase):
    def test_allow_terms_are_not_flagged(self):
        text = ("Elevate Fitness opened its Coimbatore studio in March. The seamless gutters we fitted on the roof came from Robust Roofing, "
                "and members can delve into the class list at the front desk.")
        plain = scan({"text": text, "kind": "blog"})
        self.assertIn("elevate", terms(plain))
        self.assertIn("seamless", terms(plain))
        self.assertIn("robust", terms(plain))
        self.assertIn("delve", terms(plain))
        allowed = scan({"text": text, "kind": "blog", "allow": ["Elevate Fitness", "seamless gutters", "Robust Roofing"]})
        got = terms(allowed)
        self.assertNotIn("elevate", got)
        self.assertNotIn("seamless", got)
        self.assertNotIn("robust", got)
        self.assertIn("delve", got)            # not on the allow list: still flagged, still blocking
        self.assertEqual([h["term"] for h in allowed["blocking"]], ["delve"])

    def test_banned_terms_block(self):
        r = scan({"text": HUMAN, "kind": "blog", "banned_terms": ["malty cup", "Cheap"]})
        self.assertFalse(r["pass"])
        self.assertEqual([h["term"] for h in r["blocking"]], ["malty cup"])
        self.assertEqual(r["blocking"][0]["severity"], 3)
        self.assertIn("banned", r["blocking"][0]["why"])
        self.assertIn("cheaper teas", HUMAN)   # "Cheap" is matched on word boundaries, so "cheaper" does not count
        self.assertTrue(any("malty cup" in f["sentence"] for f in r["flagged_sentences"]))

    def test_word_boundaries_and_inflections(self):
        r = scan({"text": "We delved into the keyboard settings and the vitality of the landscape gardener was plain. She is embarking on Tuesday.", "kind": "blog"})
        got = terms(r)
        self.assertIn("delve", got)
        self.assertIn("embark", got)
        self.assertNotIn("vital", got)
        self.assertNotIn("landscape (figurative)", got)
        self.assertNotIn("key (as filler adjective)", got)
        r2 = scan({"text": "The digital landscape is changing, and your wellness journey starts here.", "kind": "blog"})
        self.assertIn("landscape (figurative)", terms(r2))
        self.assertIn("journey (figurative)", terms(r2))
        r3 = scan({"text": "The journey from Chennai to Madurai takes seven hours by road.", "kind": "blog"})
        self.assertEqual(terms(r3), [])

    def test_connectives_count_double_as_openers(self):
        r = scan({"text": "Furthermore, the shop is open on Sundays. The owner, moreover, lives upstairs.", "kind": "blog"})
        sev = dict((h["term"], h["severity"]) for h in r["hits"])
        self.assertEqual(sev.get("Furthermore,"), 2)
        self.assertEqual(sev.get("moreover"), 1)


class GateConstructions(unittest.TestCase):
    def check(self, text, term):
        r = scan({"text": text, "kind": "blog"})
        self.assertIn(term, terms(r, "construction"), "%r not found in %r" % (term, terms(r)))
        return r

    def test_each_construction(self):
        self.check("It's not just a tin, it's a promise we make to every customer.", "it's not just X, it's Y")
        self.check("This isn't just tea — it's a ritual.", "X isn't just Y — it's Z")
        self.check("Good tea is not about price. It's about patience.", "it's not about X, it's about Y")
        self.check("We sell not just tea, but a way of slowing down.", "not just X, but Y")
        self.check("The blend is not only strong but also smooth.", "not only … but also")
        self.check("Whether you're a beginner or an expert, this tin has you sorted.", "Whether you're A or B")
        self.check("From the hills of Assam to your kitchen shelf, every leaf is checked.", "From X to Y, … opener")
        self.check("In a world where everyone is in a hurry, tea asks you to wait.", "In a world where …")
        self.check("Imagine waking up to the smell of fresh tea.", "Imagine … opener")
        self.check("By choosing whole leaves, you can taste the garden.", "By doing X, you can Y")
        self.check("By brewing it slowly the flavour comes through.", "By + -ing opener")
        self.check("The leaves are larger. This means that they need more room to open.", "This means that")
        self.check("We changed the packaging last year. The result? Fewer broken tins and happier couriers.", "rhetorical question, answered at once")
        self.check("Why does this matter to people who drink tea every day? Because stale leaf tastes of cardboard.", "rhetorical question, answered at once")
        self.check("Here's the truth: most supermarket tea is dust.", "colon-led reveal")
        self.check("This tea can often help to potentially improve your focus.", "hedging stack")
        self.check("Let's break it down so nothing is missed in the kitchen.", "Let's break it down")
        self.check("No fluff. No jargon. Just good tea.", "No X. No Y. Just Z.")
        self.check("In short, buy the big tin.", "summary closer")
        self.check("Some people come for the tea. Some people stay for the cake.", "mirrored sentence pair")
        self.check("First, boil the water. Second, warm the pot. Finally, add the leaves and wait.", "First, … Second, … Finally, …")

    def test_rule_of_three_is_counted_per_thousand_words(self):
        text = ("Our tea is fresh, fragrant, and affordable. The service is fast, friendly, and reliable. "
                "You will feel calm, focused, and refreshed after one cup.")
        r = self.check(text, "rule of three")
        self.assertEqual(r["triads"]["count"], 3)
        self.assertGreater(r["triads"]["per_1k"], 50)
        # a single concrete list in a longer text is left alone
        self.assertNotIn("rule of three", terms(scan({"text": HUMAN, "kind": "blog"})))


class GateRhythmAndStructure(unittest.TestCase):
    def test_flat_rhythm_and_same_starts(self):
        r = scan({"text": FLAT, "kind": "blog"})
        self.assertLess(r["rhythm"]["cv"], 0.3)
        self.assertEqual(r["rhythm"]["short"], 0)
        self.assertGreater(r["rhythm"]["uniform_share"], 0.7)
        self.assertGreaterEqual(r["rhythm"]["same_start_runs"], 1)
        self.assertGreaterEqual(r["categories"]["rhythm"], 20)
        self.assertLess(r["score"], 95)
        got = terms(r, "rhythm")
        self.assertIn("sentence lengths nearly identical", got)
        self.assertIn("no short sentences", got)
        self.assertIn("consecutive sentences starting with the same word", got)
        self.assertIn("runs of equal-length sentences", got)

    def test_structure_signals(self):
        para = "The garden sits at six hundred metres. The pickers start at dawn. The leaf reaches the factory by nine."
        md = "\n\n".join([
            "# How to Choose Loose-Leaf Tea",
            "Choosing loose-leaf tea is easier when you know how to choose by grade. The pickers start at dawn. The leaf reaches the factory by nine.",
            "## Understanding Tea Grades", para, para,
            "## Choosing the Right Leaf", para, para,
            "## Brewing the Perfect Cup", para, para,
            "- **Water:** use it just off the boil.\n- **Time:** four minutes for black tea.\n- **Milk:** add it after pouring.",
            "## What is the best water temperature for Assam tea?",
            "The best water temperature for Assam tea is between 95 and 100 degrees.",
            "## How long should Assam tea be brewed?",
            "Assam tea should be brewed for about four minutes, or five with milk.",
            "## Conclusion", para,
        ])
        r = scan({"text": md, "kind": "blog"})
        got = terms(r, "structure")
        self.assertIn("uniform paragraphs", got)
        self.assertTrue(r["paragraphs"]["uniform"])
        self.assertIn("every bullet is \"**Bold lead:** explanation\"", got)
        self.assertIn("intro restates the title", got)
        self.assertIn("FAQ answer repeats the question", got)
        self.assertTrue(any(t.startswith("closing section titled") for t in got))
        self.assertGreater(r["categories"]["structure"], 15)

    def test_parallel_headings(self):
        body = "We tried it for a month and wrote down what happened each morning before work."
        md = "\n\n".join(["## Understanding Grades", body, "## Choosing a Teapot", body + " It cracked.", "## Storing Your Leaves", body, "## Brewing at Home", body])
        r = scan({"text": md, "kind": "blog"})
        self.assertTrue(r["headings"]["parallel"])
        self.assertIn("gerund", r["headings"]["pattern"])
        self.assertIn("parallel headings", terms(r, "structure"))
        md2 = "\n\n".join(["## Grades, briefly", body, "## Which teapot?", body, "## Keep the tin shut", body])
        self.assertFalse(scan({"text": md2, "kind": "blog"})["headings"]["parallel"])

    def test_punctuation(self):
        text = ("The tin — the big one — arrived on Monday. It was dented — badly — on one side. We sent it back — again — and waited for the courier, "
                "who came on Thursday with a replacement that was also dented, though less so than the first.")
        r = scan({"text": text, "kind": "blog"})
        hit = [h for h in r["hits"] if h["kind"] == "punctuation"][0]
        self.assertEqual(hit["term"], "em-dash overuse")
        self.assertEqual(hit["severity"], 3)
        self.assertIn(hit, r["blocking"])
        self.assertFalse(r["pass"])
        mild = scan({"text": HUMAN + "\n\nThe pouch — the small one — stays at the old price.", "kind": "blog"})
        self.assertIn("em-dash density", terms(mild, "punctuation"))
        self.assertEqual(mild["blocking"], [])
        quotes = scan({"text": HUMAN.replace("It isn't.", "“It isn't,” I said. \"Not yet.\""), "kind": "blog"})
        self.assertEqual(quotes["categories"]["punctuation"], 0)     # mixed curly and straight quotes are not a tell
        bold = scan({"text": HUMAN.replace("second flush", "**second flush**").replace("Freight", "**Freight**").replace("malty cup", "**malty cup**")
                     .replace("Dooars blend", "**Dooars blend**").replace("old price", "**old price**"), "kind": "blog"})
        self.assertIn("bold phrases scattered through paragraphs", terms(bold, "punctuation"))


class GateEmojiCta(unittest.TestCase):
    def test_instagram_caption_with_emoji_bullets_and_hashtag_wall(self):
        r = scan({"text": CAPTION, "kind": "social_post", "platform": "instagram"})
        self.assertFalse(r["pass"])
        self.assertGreater(r["categories"]["emoji_cta"], 15)
        got = terms(r, "emoji_cta")
        for t in ["emoji as bullet markers", "hashtag wall", "generic hashtags", "pointing-finger call to action", "Ready to …?",
                  "don't miss out", "Let me know in the comments", "link in bio", "emoji density"]:
            self.assertIn(t, got)
        wall = [h for h in r["hits"] if h["term"] == "hashtag wall"][0]
        self.assertEqual(wall["count"], 11)
        self.assertEqual(r["categories"]["rhythm"], 0)       # under 80 words: rhythm is not judged
        self.assertTrue(any("Under 80 words" in n for n in r["notes"]))

    def test_plain_caption_with_one_emoji_passes(self):
        r = scan({"text": GOOD_CAPTION, "kind": "social_post", "platform": "instagram"})
        self.assertEqual(r["categories"]["emoji_cta"], 0, r["hits"])
        self.assertGreaterEqual(r["score"], 95)
        self.assertTrue(r["pass"])

    def test_emoji_in_an_article_is_flagged(self):
        r = scan({"text": HUMAN + "\n\nThanks for reading 🙏", "kind": "blog"})
        self.assertIn("emoji in body copy", terms(r, "emoji_cta"))
        self.assertLess(r["score"], 96)

    def test_broetry_and_linkedin_bait(self):
        post = "\n\n".join(["I got fired in 2019.", "It was the best thing that happened to me.", "Here's what I learned:", "Titles don't matter.",
                            "People do.", "Show up every day.", "The rest follows.", "Agree?"])
        r = scan({"text": post, "kind": "social_post", "platform": "linkedin"})
        got = terms(r, "emoji_cta")
        self.assertIn("one sentence per line (\"broetry\")", got)
        self.assertIn("Here's what I learned", got)
        self.assertIn("Thoughts? / Agree?", got)
        self.assertFalse(r["pass"])


class GateVoiceManyRules(unittest.TestCase):
    def test_voice_distance(self):
        own = voice_vector(md_to_text(HUMAN))
        near = scan({"text": HUMAN, "kind": "blog", "voice": own})
        self.assertIsNotNone(near["voice_distance"])
        self.assertLess(near["voice_distance"], 0.2)
        self.assertEqual(near["categories"]["voice"], 0)
        far_voice = {"sentence_len_mean": 34, "sentence_len_cv": 0.2, "paragraph_len_mean": 180, "word_len_mean": 5.9, "flesch": 22, "first_plural": 0,
                     "second": 0, "first_singular": 0, "question_rate": 0, "exclamation_rate": 0, "contraction_rate": 0, "emdash_per_1k": 9, "ttr": 0.4}
        far = scan({"text": HUMAN, "kind": "blog", "voice": far_voice})
        self.assertGreater(far["voice_distance"], 0.45)
        self.assertGreater(far["categories"]["voice"], 0)
        self.assertLessEqual(far["categories"]["voice"], 8)
        self.assertTrue(any("voice distance" in n for n in far["notes"]))
        self.assertIsNone(scan({"text": HUMAN, "kind": "blog"})["voice_distance"])

    def test_scan_many(self):
        r = scan_many({"items": [{"id": "a", "text": HUMAN, "kind": "blog"}, {"id": "b", "text": LLM, "kind": "blog"},
                                 {"id": 7, "text": CAPTION, "kind": "social_post", "platform": "instagram"}], "threshold": 95})
        self.assertEqual(sorted(r["results"]), ["7", "a", "b"])
        self.assertEqual(r["passed"], 1)
        self.assertEqual(r["failed"], 2)
        self.assertAlmostEqual(r["average"], round(sum(x["score"] for x in r["results"].values()) / 3.0, 1))
        self.assertIsNone(scan_many({"items": []})["average"])
        with self.assertRaises(ValueError):
            scan_many({})

    def test_threshold(self):
        text = HUMAN + "\n\nThe tins are robust."
        r = scan({"text": text, "kind": "blog"})
        self.assertLess(r["score"], 100)
        self.assertTrue(scan({"text": text, "kind": "blog", "threshold": 80})["pass"])
        self.assertFalse(scan({"text": text, "kind": "blog", "threshold": 100})["pass"])

    def test_rules_teach(self):
        r = rules({"kind": "blog"})
        for k in ["why_ai_is_predictable", "never_use", "avoid", "constructions", "rhythm_rules", "structure_rules", "platform_rules"]:
            self.assertTrue(r[k], k)
        self.assertGreaterEqual(len(r["why_ai_is_predictable"]), 12)
        for row in r["why_ai_is_predictable"]:
            self.assertEqual(sorted(row), ["instead", "pattern", "why"])
            self.assertGreater(len(row["why"]), 80)
            self.assertGreater(len(row["instead"]), 30)
        teaching = " ".join(row["why"] for row in r["why_ai_is_predictable"]).lower()
        for idea in ["probable", "training data", "left to right", "revis", "marketing", "avoid"]:
            self.assertIn(idea, teaching)
        self.assertIn("delve", r["never_use"])
        self.assertIn("leverage", r["avoid"])
        self.assertGreaterEqual(r["lexicon_size"], 220)
        self.assertTrue(any("emoji" in p.lower() for p in r["platform_rules"]))
        social = rules({"kind": "social_post", "platform": "linkedin"})
        self.assertTrue(any("hashtag" in p.lower() for p in social["platform_rules"]))
        self.assertTrue(any("LinkedIn" in p for p in social["platform_rules"]))
        self.assertNotEqual(social["platform_rules"], r["platform_rules"])

    def test_lexicon_size_and_fields(self):
        entries = COMMANDS["gate_lexicon"]({})["entries"]
        self.assertGreaterEqual(len(entries), 220)
        self.assertEqual(len(set(e["term"].lower() for e in entries)), len(entries))
        for e in entries:
            self.assertIn(e["severity"], [1, 2, 3])
            self.assertGreater(len(e["why"]), 40, e["term"])
            self.assertGreater(len(e["fix"]), 5, e["term"])
        self.assertEqual(sorted(k for k in COMMANDS if k != "gate_lexicon"), ["gate_autofix", "gate_rules", "gate_scan", "gate_scan_many"])


if __name__ == "__main__":
    unittest.main()
