"""Sentence shapes that language models over-produce, and the teaching text behind the whole gate.

A construction is (term, pattern, severity, why, fix, opener). `opener` patterns are tried only at the start of a sentence;
the others are searched across a whole paragraph, so a shape that spans two sentences ("It's not about X. It's about Y.") is caught.
"""
import re

_I = re.I

W_CONTRAST = ("Manufactured contrast. Generating left to right, a model finds it easy to set up a weak claim and knock it down, because the second "
              "half is then highly predictable from the first. The shape sounds insightful and commits to nothing. A person states the claim they mean.")
W_SYMMETRY = ("Symmetric structure. A model writes each clause as the most likely follow-up to the last one, and the most likely follow-up to a "
              "pattern is the same pattern again. People break the pattern because they are thinking about the content, not the cadence.")
W_AUDIENCE = ("Audience hedge. The model does not know who is reading, so it addresses everyone at once. A writer picks one reader and talks to them.")
W_SCENE = ("Stock scene-setting. Before it has anything specific to say, the model warms up with the commonest opening move in its training data. "
           "A person starts with the particular: the number, the place, the complaint.")
W_QA = ("Self-answered question. Marketing copy in the training data uses a question as a drum-roll, so the model does too, then answers it in the "
        "next breath. Nobody talks like that; say the answer.")
W_REVEAL = ("Announced reveal. The model promises that something is coming instead of saying it, a habit learned from clickbait and newsletters. "
            "The sentence after the colon nearly always works on its own.")
W_PAYOFF = ("Formula payoff sentence. 'By doing X, you can Y' is the model's default way to join an action to a benefit, so it recurs paragraph after "
            "paragraph. A person varies it, or just says what happened when someone did X.")
W_HEDGE = ("Hedging stack. Models are tuned to avoid overclaiming, so they pile qualifier on qualifier until the sentence says nothing. "
           "Commit to the claim, with its real limits, or leave it out.")
W_SIGNPOST = ("Over-signposting. The model narrates its own outline because instructional text in its training data does. "
              "Readers can follow three points without being told there are three.")
W_CLOSER = ("Summary closer. A model ends by restating what it has just said, because essays in its training data end that way and because it "
            "cannot judge that the reader already has the point. A person stops when they have finished, or ends on the next step.")
W_ASSIST = ("Assistant voice. The chat register (talking the user through a task) has leaked into published copy.")

CONSTRUCTIONS = [
    ("it's not just X, it's Y", re.compile(r"\b(?:it|this|that|they|we|he|she)(?:['’]s|['’]re| is| are| was) not (?:just|only|merely|simply) [^.;!?]{2,70}?[,;—–-]+ ?(?:it|this|that|they|we|he|she)(?:['’]s|['’]re| is| are| was)\b", _I),
     3, W_CONTRAST, "State Y on its own, with the detail that makes it true.", False),
    ("X isn't just Y — it's Z", re.compile(r"\b(?:isn['’]t|aren['’]t|wasn['’]t|is not|are not) (?:just|only|merely|simply) [^.;!?]{2,70}?(?:[,;—–]| - |[.!] ) ?(?:it|they|that|this)(?:['’]s|['’]re| is| are)\b", _I),
     3, W_CONTRAST, "Say what Z is and drop the set-up.", False),
    ("it's not about X, it's about Y", re.compile(r"\b(?:is|was|it['’]s|isn['’]t|that['’]s) not? ?about [^.;!?]{2,70}?(?:[,;—–]| - |[.!] ) ?(?:it|this|that)(?:['’]s| is| was) (?:all )?about\b", _I),
     3, W_CONTRAST, "Say what it is about.", False),
    ("not just X, but Y", re.compile(r"\bnot (?:just|merely|simply) [^.;!?]{2,70}?,? but\b", _I),
     3, W_CONTRAST, "Use 'and', or keep only the half that matters.", False),
    ("not only … but also", re.compile(r"\bnot only\b[^.;!?]{2,90}?\bbut (?:also|it|they|we|you)?\b", _I),
     3, W_CONTRAST, "Use 'and', or split into two sentences.", False),
    ("more than just", re.compile(r"\b(?:more|much more|so much more) than (?:just|simply|merely)\b", _I),
     3, W_CONTRAST, "Say what else it is.", False),
    ("Whether you're A or B", re.compile(r"\bwhether (?:you['’]re|you are|you|it['’]s|they['’]re|we['’]re) [^.;!?]{2,80}?\bor\b", _I),
     3, W_AUDIENCE, "Address the one reader this piece is for.", False),
    ("From X to Y, … opener", re.compile(r"From [^.,;!?]{2,45}? to [^.,;!?]{2,45}?,", _I),
     2, W_SCENE, "Start with the point; name the two things later if they matter.", True),
    ("In a world where …", re.compile(r"\bin (?:a|an|the) (?:world|era|age|time|society|landscape|market) (?:where|when|of|in which|that)\b", _I),
     3, W_SCENE, "Delete the opener and start with the fact.", False),
    ("Imagine … opener", re.compile(r"(?:Imagine|Picture|Envision)\b", _I),
     2, W_SCENE, "Describe a real case instead of asking the reader to invent one.", True),
    ("By + -ing opener", re.compile(r"By [a-z]+ing\b", _I),
     1, W_PAYOFF, "Lead with the subject: who does what.", True),
    ("By doing X, you can Y", re.compile(r"\bby [a-z]+ing [^.;!?]{2,80}?, (?:you|we|businesses|companies|brands|teams|organi[sz]ations|they)(?: can|['’]ll| will| are able to)\b", _I),
     2, W_PAYOFF, "Say what happened when someone did X.", False),
    ("This means that", re.compile(r"\b(?:this|that|which) means (?:that )?(?=[a-z])", _I),
     1, W_SIGNPOST, "Join the two facts with 'so', or let the second sentence stand.", False),
    ("rhetorical question, answered at once", None, 2, W_QA, "Delete the question and keep the answer.", False),
    ("colon-led reveal", re.compile(r"(?:\b(?:here['’]s|here is) (?:the|what|why|how|a|an|my|where)\b[^.:!?]{0,50}:|\b(?:the|my) (?:truth|reality|secret|catch|kicker|result|answer|problem|solution|good news|bad news|bottom line|takeaway|lesson|point|verdict)(?: is)?:)", _I),
     2, W_REVEAL, "Delete everything up to the colon.", False),
    ("Here's why/what/how", re.compile(r"\bhere['’]s (?:why|what|how|where)\b(?![^.:!?]{0,50}:)", _I),
     2, W_REVEAL, "Cut the hook and make the point.", False),
    ("Let's break it down", re.compile(r"\blet(?:['’]s| us| me) (?:break (?:it|this|that|them) down|take a (?:closer )?look|get started|walk through|start with the basics)\b", _I),
     3, W_ASSIST, "Delete it; the next sentence is the breakdown.", False),
    ("No X. No Y. Just Z.", re.compile(r"\bNo [^.!?,]{2,30}[.!,] No [^.!?,]{2,30}[.!,](?: (?:Just|Only|No) [^.!?]{2,40}[.!])?"),
     2, W_SYMMETRY, "Write one ordinary sentence.", False),
    ("hedging stack", None, 2, W_HEDGE, "Keep one qualifier at most; say when the claim holds.", False),
    ("First, … Second, … Finally, …", None, 2, W_SIGNPOST, "Drop the ordinals, or use a numbered list if the order matters.", False),
    ("mirrored sentence pair", None, 2, W_SYMMETRY, "Merge the pair or change the shape of one of them.", False),
    ("rule of three", None, 1, W_SYMMETRY, "Keep the one item you can back up; or list two, or four, with specifics.", False),
    ("summary closer", re.compile(r"(?:In short|In summary|In essence|In a nutshell|To sum (?:it )?up|To put it simply|Put simply|Simply put|All in all|Long story short|The bottom line|The takeaway|At the end of the day|When all is said and done|All things considered)\b", _I),
     2, W_CLOSER, "Delete the phrase; if the sentence only repeats the piece, delete the sentence.", True),
    ("As we move forward", re.compile(r"\bas (?:we|you|technology|the (?:world|industry|market)) (?:move|moves|look|looks|continue|continues|head|heads) (?:forward|ahead|into|to evolve|to grow)\b", _I),
     3, W_CLOSER, "End on a concrete next step.", False),
    ("Remember, …", re.compile(r"(?:Remember|Keep in mind|Bear in mind|Don['’]t forget),? (?:that\b|,|:)|(?:Remember|Keep in mind):", _I),
     2, W_ASSIST, "State the fact without instructing the reader to remember it.", True),
    ("Think of it as", re.compile(r"\bthink of (?:it|this|them|that) (?:as|like)\b", _I),
     2, W_REVEAL, "Use the comparison directly, or drop it.", False),
    ("The short answer is", re.compile(r"\bthe (?:short|simple|quick|honest) answer(?: is|\?|:)", _I),
     2, W_ASSIST, "Give the answer.", False),
    ("So, what does this mean", re.compile(r"\b(?:so,? )?(?:what does (?:this|that|it) (?:all )?mean|why does (?:this|that|it) matter|what(?:['’]s| is) the (?:catch|takeaway|solution|answer|secret))\b", _I),
     2, W_QA, "Say what it means.", False),
]

HEDGES = set("can could may might often typically generally potentially possibly perhaps somewhat arguably usually sometimes help helps tend tends "
             "likely relatively fairly quite somewhat seemingly presumably".split())

TEACH = [
    {"pattern": "Machine vocabulary (delve, tapestry, testament to, realm, leverage, seamless, robust, pivotal, vibrant …)",
     "why": "A language model writes by choosing a highly probable next word. Asked for 'engaging, professional' copy, the probable words are the ones "
            "that fill marketing copy, press releases, brochures and school essays. Every model draws on the same pool, so the same few hundred words appear in "
            "millions of outputs and readers have learned to spot them.",
     "instead": "Use the plain word a person would say aloud ('use', 'help', 'shows', 'important'), and replace praise with the fact that earns it."},
    {"pattern": "Stock openers (In today's fast-paced world …, In the ever-evolving landscape of …, Imagine …, Have you ever wondered …)",
     "why": "At the first sentence the model has the least context, so it falls back on the most common opening in its training data. "
            "The opener is interchangeable: it could sit on top of any article on any subject.",
     "instead": "Open with something only this piece could say: a figure, a named place, a customer's complaint, the conclusion itself."},
    {"pattern": "Manufactured contrast (It's not just X, it's Y; not only … but also; it's not about X, it's about Y)",
     "why": "Text is generated left to right. Setting up a weak claim and correcting it makes the second half almost fully determined by the first, "
            "which is exactly the kind of low-surprise continuation a model prefers. It sounds like insight and asserts nothing.",
     "instead": "Say the thing you believe in one direct sentence, then support it."},
    {"pattern": "Rule of three (fast, reliable, and affordable; save time, cut costs, and grow revenue)",
     "why": "Triplets are the commonest list length in rhetoric and advertising, so three is the most probable number of items. "
            "The model fills the three slots with near-synonyms because it is completing a rhythm, not reporting facts.",
     "instead": "List what is actually true, however many items that is. One specific item beats three general ones."},
    {"pattern": "Even sentence rhythm (every sentence 15 to 22 words, no fragments, no long sentences)",
     "why": "Each sentence is generated toward an average length and an average shape. Human writers are irregular: sentence length in real prose "
            "varies with a coefficient of variation of roughly 0.55 to 0.9; unedited model prose sits near 0.3 to 0.4.",
     "instead": "Mix lengths on purpose. A four-word sentence. Then one that runs to thirty words because the thought needs the room and the clauses "
                "depend on each other."},
    {"pattern": "Uniform paragraphs and sections (every paragraph three sentences, every section the same size)",
     "why": "The model has no sense of which point deserves more space, so it gives every point the same amount. "
            "It also never revises: a human draft gets uneven because the writer cuts one part and expands another.",
     "instead": "Give the hard point four paragraphs and the easy one a single line. Let a one-sentence paragraph stand when it carries weight."},
    {"pattern": "Parallel headings (Understanding X / Choosing Y / Maximising Z; How to …, How to …; Title: Subtitle everywhere)",
     "why": "Headings are produced as a list, and the likeliest next list item copies the grammar of the previous one. "
            "The outline ends up looking like a template because, statistically, it is one.",
     "instead": "Write each heading for its own section: a question here, a blunt statement there, a plain label where that is clearest."},
    {"pattern": "Bulleted lists where every bullet is '**Bold lead:** explanation'",
     "why": "This is the chat-assistant answer format, trained into models because it scans well in a chat window. "
            "It has become one of the most recognisable signatures of generated text.",
     "instead": "Write the points as prose, or as plain bullets of unequal length. Bold only what a reader must not miss, once or twice per piece."},
    {"pattern": "Em-dash habit (more than 3 per 1,000 words) and semicolon strings",
     "why": "Models over-use the em-dash as an all-purpose joint, because it lets a sentence keep going without the model having to commit to a "
            "grammatical structure. Edited human prose averages well under 3 per 1,000 words.",
     "instead": "Use a full stop, a comma or brackets. Keep a dash for the rare aside that really interrupts."},
    {"pattern": "Hedging and safety language (can often help to, may potentially, it's important to note, generally speaking)",
     "why": "Models are trained to avoid false or risky statements, so they qualify everything by reflex. "
            "A stack of qualifiers is the safest possible sentence and the least useful one.",
     "instead": "Commit: state the claim with its real boundary ('works on cotton, not on silk') or leave it out."},
    {"pattern": "Connective scaffolding (Moreover, Furthermore, Additionally, Ultimately, In conclusion)",
     "why": "Formal linking words are a cheap way to make separate sentences look like an argument, and essays in the training data are full of them. "
            "The model adds them even when the next sentence has no logical link to the last.",
     "instead": "Let the order of the facts carry the logic. Use 'and', 'but', 'so', or nothing."},
    {"pattern": "Self-answered questions and announced reveals (The result? …; Here's the truth: …; The best part? …)",
     "why": "Sales pages and newsletters in the training data build suspense this way, so the model imitates the drum-roll. "
            "It cannot tell that the suspense is unearned.",
     "instead": "Delete the question or the announcement. The sentence that follows almost always stands by itself."},
    {"pattern": "Summary endings (In conclusion, Ultimately, Final Thoughts, a closing paragraph that restates the article)",
     "why": "School essays end with a recap, so that is the most probable ending. The model also has no way to judge that the reader "
            "already has the point.",
     "instead": "Stop when the last useful thing has been said, or end on what the reader should do next, with the detail needed to do it."},
    {"pattern": "Generic specifics (studies show, many experts, a wide range of, countless, significant)",
     "why": "The model does not hold the figure, the name or the date, but the sentence needs something in that slot, so it produces a word "
            "that is shaped like evidence. Real writers have the source in front of them.",
     "instead": "Give the number, the name, the year, the price. If the brief does not supply one, cut the claim."},
    {"pattern": "Emoji bullets, pointing-finger calls to action and hashtag walls on social posts",
     "why": "Engagement-bait posts are heavily represented in scraped social data, so the model treats ✅ lists, 👉 arrows, 'Let me know in the "
            "comments 👇' and fifteen generic hashtags as the standard shape of a post.",
     "instead": "Write the caption the way a person at the brand would type it on their phone: one thought, at most one or two emoji in the "
                "sentence where they add tone, three to five hashtags that someone actually searches."},
    {"pattern": "One sentence per line ('broetry') and 'Here's what I learned:' hooks",
     "why": "Viral LinkedIn posts follow this template and the model has seen thousands. It reproduces the layout without the experience "
            "that made the originals work.",
     "instead": "Write normal short paragraphs. Open with what happened, to whom, and when."},
]

RHYTHM_RULES = [
    "Vary sentence length: the coefficient of variation of words per sentence should sit between 0.55 and 0.9.",
    "Include at least one sentence of five words or fewer and, in anything over 300 words, at least one of 30 words or more.",
    "No more than two consecutive sentences within three words of each other in length.",
    "Never start three sentences in a row with the same word.",
    "No more than 70% of sentences within ±3 words of the average.",
]

STRUCTURE_RULES = [
    "Paragraphs of different lengths: fewer than 70% may share the same sentence count. A one-sentence paragraph is allowed.",
    "Sections of different sizes: give more room to the harder point.",
    "Headings must not all share one grammatical pattern (all gerunds, all 'How to', all questions, all 'Title: Subtitle').",
    "No bullet list where every bullet is '**Bold lead:** explanation'.",
    "The first sentence must not restate the title.",
    "No closing section called Conclusion, Final Thoughts, Wrapping Up, In Summary or Key Takeaways.",
    "FAQ answers start with the answer, not with the question repeated.",
    "Em-dashes: at most 3 per 1,000 words (more than 7 blocks the piece). Few semicolons, no bold scattered through paragraphs, "
    "no ellipses for drama, exclamation marks only where someone would shout.",
]
