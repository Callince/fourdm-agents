"""The AI check gate's vocabulary: words and phrases that language models over-produce.

Every entry carries a severity (3 = never, blocks the gate; 2 = avoid; 1 = fine once, a tell in volume), a `why`
(the reason a model reaches for it) and a `fix` (what a person writes instead).

Entries are written as  (label, severity, fix[, mode])  inside a family that shares one `why`.
  mode "v"   the first word is a verb: its -s / -ed / -ing forms match too
  mode "s"   an optional plural s
  mode "^"   only counts when it opens a sentence (connectives)
  mode "rx:…" a regular expression (non-capturing groups only); the label is what the user sees
"""
import re

W_GRAND = ("Grand vocabulary. A model writes the most probable next word, and after a request for 'engaging' or 'professional' copy the most "
           "probable word is the elevated one it saw in millions of press releases and essays. A person uses the plain word.")
W_VERB = ("Inflated verb. Models learned from corporate and marketing copy, where 'use' became 'leverage' and 'help' became 'empower'; "
          "the inflated verb is statistically the safest choice in a business sentence, so it turns up in almost every output.")
W_BROCHURE = ("Brochure adjective. It praises without saying anything that could be checked, which is exactly why a model picks it: "
              "a vague compliment is never wrong, so it is the low-risk continuation. A person states the fact that earns the praise.")
W_METAPHOR = ("Stock metaphor. A model cannot notice that an image is worn out; it only knows the image is common after this kind of sentence. "
              "The same handful of metaphors therefore recur across millions of outputs and readers now recognise them on sight.")
W_CONNECT = ("Essay connective. Models are trained to sound coherent, and the cheapest way to signal coherence is to bolt a formal linking word "
             "on the front of a sentence. People let the logic carry the link, or use 'and', 'but', 'so'.")
W_HEDGE = ("Safety hedge. Models are tuned to avoid being wrong, so they soften and qualify claims by reflex. "
           "A writer who knows the subject commits to the claim or leaves it out.")
W_FILLER = ("Filler phrase. It adds words without adding meaning. A model generates left to right and never goes back to cut, "
            "so the padding a human editor would delete stays in.")
W_OPENER = ("Stock opener. With nothing specific to say yet, the model starts with the most common first line in its training data. "
            "A person opens with the particular thing they know: a number, a scene, a complaint, the point.")
W_ASSIST = ("Assistant voice. This is the chat model talking to its user, not a writer talking to a reader; it leaks in because the model's "
            "default register is a helpful reply. Published copy never announces itself or offers further help.")
W_HYPE = ("Sales hype. Models absorbed advertising copy wholesale, so the stock promise is the likeliest phrase whenever a product is mentioned. "
          "Readers have seen it on every landing page; a concrete result or a price persuades, a slogan does not.")
W_TRAVEL = ("Travel-brochure phrasing. Place descriptions in the training data are overwhelmingly tourism copy, so every town 'nestles' and every "
            "market 'bustles'. Someone who has been there names what they saw, heard or paid.")
W_VAGUE = ("Vague quantity or intensifier. A model has no figure to hand, so it writes a word that sounds like one. "
           "A person who knows the number gives it; one who does not drops the claim.")
W_SOCIAL = ("Engagement-post boilerplate. The model has seen the phrase at the top of countless LinkedIn and Instagram posts, "
            "so it treats it as how such a post begins. Real posts start with the news itself.")
W_CORP = ("Corporate cliché. Meeting-room language is over-represented in business writing online, and a model reproduces it whenever the "
          "topic is work. Say the literal thing.")

FAMILIES = [
    (W_GRAND, [
        ("delve", 3, "Say 'look at' or 'go through', or just make the point.", "v"),
        ("tapestry", 3, "Drop the metaphor; name the actual parts.", "s"),
        ("testament to", 3, "Say 'shows' or 'proves', then give the evidence."),
        ("in the realm of", 3, "Say 'in', or name the field."),
        ("realm", 2, "Name the field or subject plainly.", "s"),
        ("embark", 3, "Say 'start' or 'begin'.", "v"),
        ("multifaceted", 3, "Say how many sides there are and name them."),
        ("kaleidoscope", 3, "Describe what is actually there."),
        ("symphony of", 3, "Describe what is actually there."),
        ("beacon of", 3, "Say what the thing does for people."),
        ("mosaic of", 2, "Name the pieces."),
        ("labyrinth", 2, "Say what makes it confusing.", "rx:labyrinth(?:s|ine)?"),
        ("intricate", 2, "Say what the detail is.", "rx:intricate(?:ly)?|intricac(?:y|ies)"),
        ("profound", 2, "Say what changed and by how much.", "rx:profound(?:ly)?"),
        ("enigmatic", 2, "Say what is unknown about it."),
        ("paramount", 2, "Say 'most important', and why."),
        ("pivotal", 2, "Say what turned on it."),
        ("crucial", 2, "Say what goes wrong without it.", "rx:crucial(?:ly)?"),
        ("vital", 2, "Say what depends on it.", "rx:vital(?:ly)?"),
        ("indispensable", 2, "Say what you could not do without it."),
        ("invaluable", 2, "Say what it saved or earned."),
        ("noteworthy", 2, "Just note it."),
        ("commendable", 2, "Say what was done well."),
        ("esteemed", 2, "Give the credential instead."),
        ("renowned", 2, "Say what it is known for, and by whom."),
        ("holistic", 2, "Say which parts are covered.", "rx:holistic(?:ally)?"),
        ("nuanced", 1, "State the distinction."),
        ("myriad", 2, "Say 'many', or give the number."),
        ("a myriad of", 3, "Say 'many', or give the number."),
        ("plethora", 3, "Say 'many', or give the number."),
        ("an array of", 2, "Name them, or give the number.", "rx:an? (?:wide |vast |broad |diverse |impressive )?array of"),
        ("daunting", 2, "Say what makes it hard."),
        ("underscore", 2, "Say 'shows'.", "v"),
        ("illuminate", 2, "Say 'explains' or 'shows'.", "v"),
        ("shed light on", 2, "Say 'explains'.", "rx:shed(?:s|ding)? (?:some |new |more )?light on"),
    ]),
    (W_VERB, [
        ("leverage", 2, "Say 'use'.", "v"),
        ("harness", 2, "Say 'use'.", "rx:harness(?:es|ed|ing)?"),
        ("utilize", 2, "Say 'use'.", "rx:utili[sz](?:e|es|ed|ing)"),
        ("foster", 2, "Say 'build', 'encourage' or 'grow'.", "v"),
        ("elevate", 2, "Say 'improve', and by how much.", "v"),
        ("elevate your", 3, "Say what gets better, in the reader's terms."),
        ("empower", 2, "Say what the reader can now do.", "v"),
        ("streamline", 2, "Name the step that disappears.", "v"),
        ("facilitate", 1, "Say 'help', or name the action.", "v"),
        ("enhance", 1, "Say 'improve', and give the measure.", "v"),
        ("bolster", 2, "Say 'strengthen' or 'add to'.", "v"),
        ("spearhead", 2, "Say 'lead' or 'start'.", "v"),
        ("garner", 2, "Say 'get' or 'win'.", "v"),
        ("showcase", 2, "Say 'show'.", "v"),
        ("cultivate", 1, "Say 'build' or 'grow'.", "v"),
        ("amplify", 1, "Say 'increase', and by how much.", "rx:amplif(?:y|ies|ied|ying)"),
        ("resonate with", 2, "Say who liked it and what they did.", "rx:resonat(?:e|es|ed|ing) (?:deeply |strongly )?with"),
        ("captivate", 2, "Say what held people's attention.", "v"),
        ("immerse yourself", 2, "Say what the reader will actually do there."),
        ("unpack", 2, "Say 'explain'.", "v"),
        ("demystify", 2, "Say 'explain'.", "rx:demystif(?:y|ies|ied|ying)"),
        ("redefine", 2, "Say what is different now.", "v"),
        ("reimagine", 2, "Say what was changed.", "v"),
        ("revolutionize", 2, "Give the change and the number.", "rx:revolutioni[sz](?:e|es|ed|ing)"),
        ("supercharge", 3, "Say what gets faster or bigger, with the figure.", "v"),
        ("turbocharge", 3, "Say what gets faster, with the figure.", "v"),
        ("skyrocket", 2, "Give the before and after figures.", "v"),
        ("unlock", 2, "Say 'get', 'open' or 'reach'.", "v"),
        ("unlock the power of", 3, "Say what the thing lets the reader do.",
         "rx:unlock(?:s|ed|ing)? (?:the |your |its |their )(?:full |true |hidden )?(?:power|potential|secrets?|benefits|magic)"),
        ("unleash", 3, "Say 'release' or 'use', or say what happens.", "rx:unleash(?:es|ed|ing)?"),
        ("ignite", 2, "Say 'start'.", "v"),
        ("navigate the complexities", 3, "Say what is hard and how to handle it.",
         "rx:navigat(?:e|es|ed|ing) (?:the |this |these |today['’]s |life['’]s |an? )?(?:[a-z-]+ )?(?:complexit(?:y|ies)|intricacies|challenges|landscape|world of|waters|maze|nuances|uncertaint(?:y|ies))"),
        ("serves as", 2, "Say 'is'.", "rx:serv(?:e|es|ed|ing) as"),
        ("stands as", 2, "Say 'is'.", "rx:st(?:ands|and|ood|anding) as"),
        ("boasts", 2, "Say 'has'.", "rx:boast(?:s|ed|ing)?"),
        ("aims to", 1, "Say what it does.", "rx:aim(?:s|ed|ing)? to"),
        ("seeks to", 2, "Say what it does.", "rx:seek(?:s|ing)? to"),
        ("strives to", 1, "Say what it does.", "rx:striv(?:e|es|ing) (?:to|for)"),
        ("ensure", 1, "Say 'make sure', or say how.", "v"),
        ("cater to", 1, "Say who it is for.", "rx:cater(?:s|ed|ing)? to"),
        ("tap into", 1, "Say 'use'.", "rx:tap(?:s|ped|ping)? into"),
        ("thrive", 1, "Say what doing well looks like.", "v"),
        ("embrace", 1, "Say 'adopt', 'accept' or 'start using'.", "v"),
        ("pave the way", 2, "Say what it makes possible.", "rx:pav(?:e|es|ed|ing) the way"),
        ("push the boundaries", 2, "Say what was done that had not been done.", "rx:push(?:es|ed|ing)? the (?:boundaries|envelope|limits)"),
        ("bridge the gap", 2, "Name the two things and how they are joined.", "rx:bridg(?:e|es|ed|ing) the gap"),
    ]),
    (W_BROCHURE, [
        ("seamless", 2, "Say what happens without the reader having to do anything.", "rx:seamless(?:ly)?"),
        ("robust", 2, "Say what makes it strong: the load, the uptime, the test."),
        ("cutting-edge", 3, "Name the technology and what it does."),
        ("state-of-the-art", 3, "Name the equipment or method."),
        ("best-in-class", 3, "Give the comparison that proves it."),
        ("world-class", 2, "Give the ranking, award or result."),
        ("top-notch", 2, "Say what is good about it."),
        ("top-tier", 2, "Say what is good about it."),
        ("next-level", 2, "Say what is better and by how much."),
        ("next-generation", 2, "Say what is new in it."),
        ("groundbreaking", 2, "Say what it did first."),
        ("revolutionary", 2, "Say what it changed."),
        ("transformative", 2, "Give the change and the number."),
        ("game-changer", 3, "Say what it changes, with a figure."),
        ("game-changing", 3, "Say what it changes, with a figure."),
        ("innovative", 1, "Say what is new about it."),
        ("unparalleled", 2, "Give the comparison."),
        ("unrivalled", 2, "Give the comparison.", "rx:unrivall?ed"),
        ("unmatched", 1, "Give the comparison."),
        ("second to none", 2, "Give the comparison."),
        ("unwavering", 2, "Give the proof: years, record, guarantee."),
        ("meticulous", 2, "Describe the care taken: the steps, the checks.", "rx:meticulous(?:ly)?"),
        ("bespoke", 2, "Say what is made to order."),
        ("curated", 2, "Say who chose them and on what basis.", "rx:(?:carefully |expertly |hand-?)?curat(?:ed|es|e|ing)"),
        ("handpicked", 2, "Say who chose them and on what basis.", "rx:hand-?picked"),
        ("exquisite", 2, "Describe it."),
        ("breathtaking", 2, "Describe the view."),
        ("stunning", 1, "Describe it."),
        ("captivating", 2, "Say what holds the attention."),
        ("enchanting", 2, "Describe it."),
        ("timeless", 1, "Say how long it has lasted."),
        ("effortless", 2, "Say how many steps or minutes it takes.", "rx:effortless(?:ly)?"),
        ("comprehensive", 1, "Say what is covered."),
        ("exceptional", 1, "Give the result."),
        ("remarkable", 1, "Say what is worth remarking on.", "rx:remarkabl[ey]"),
        ("premier", 1, "Give the ranking or drop it."),
        ("impactful", 2, "Say what the effect was."),
        ("actionable", 2, "Give the action."),
        ("results-driven", 2, "Give a result."),
        ("data-driven", 1, "Name the data."),
        ("forward-thinking", 2, "Say what was done early."),
        ("future-proof", 2, "Say how long it will last, and why."),
        ("user-friendly", 1, "Say what makes it easy."),
        ("dynamic", 1, "Say what changes."),
        ("compelling", 1, "Say what persuades."),
        ("tailored", 1, "Say what is adjusted for whom.", "rx:tailor(?:ed|-made)"),
        ("tailored solutions", 2, "Name the service."),
        ("unique needs", 2, "Name the need."),
        ("commitment to excellence", 3, "Give one thing you do that competitors skip."),
        ("strive for excellence", 3, "Give one thing you do that competitors skip.", "rx:striv(?:e|es|ing) for excellence"),
        ("committed to providing", 2, "Say what you provide.", "rx:(?:committed|dedicated) to (?:providing|delivering|offering)"),
        ("we pride ourselves", 2, "State the fact you are proud of.", "rx:(?:we )?prid(?:e|es) (?:ourselves|itself|themselves) on"),
        ("one-stop shop", 2, "List what is sold."),
        ("something for everyone", 2, "Say who it suits and who it does not."),
        ("must-have", 1, "Say who needs it and why."),
        ("experience the difference", 2, "Name the difference."),
    ]),
    (W_METAPHOR, [
        ("landscape (figurative)", 2, "Name the market, field or situation directly.",
         "rx:(?:(?:digital|business|competitive|marketing|media|technological|tech|ever-(?:evolving|changing)|evolving|changing|modern|current|regulatory|"
         "economic|political|financial|educational|retail|healthcare|industry|global|social|cultural|content|seo|ai|security|threat|legal|corporate|"
         "professional|startup|e-?commerce|energy|market|talent|consumer)\\s+landscapes?|landscapes? of)"),
        ("journey (figurative)", 2, "Say what the person is doing: learning, buying, losing weight, building.",
         "rx:(?:(?:your|our|their|my|his|her|the|this|a|every|customer|buyer|user|wellness|fitness|health|skincare|weight[- ]loss|learning|growth|healing|"
         "career|entrepreneurial|brand|digital|personal|spiritual|culinary|transformation|parenting|financial|leadership)\\s+journeys?(?! time| times| home| back| by | from | to [A-Z])"
         "|journeys? (?:of|towards?|into) (?:self|discovery|growth|healing|becoming|success|wellness|learning|mastery|transformation))"),
        ("treasure trove", 2, "Say how many, and of what."),
        ("hidden gem", 2, "Say why few people know it.", "s"),
        ("melting pot", 2, "Name the groups."),
        ("cornerstone", 2, "Say what rests on it.", "s"),
        ("linchpin", 2, "Say what fails without it."),
        ("bedrock", 2, "Say what rests on it."),
        ("hallmark", 1, "Say 'sign' or 'mark'.", "s"),
        ("catalyst", 2, "Say what it started.", "s"),
        ("double-edged sword", 2, "Name the benefit and the cost."),
        ("tip of the iceberg", 2, "Say how much more there is."),
        ("a breath of fresh air", 2, "Say what is different."),
        ("food for thought", 2, "State the thought."),
        ("stand the test of time", 2, "Say how long it has lasted.", "rx:st(?:and|ands|ood|anding) the test of time"),
        ("to new heights", 2, "Give the figure reached."),
        ("at its core", 2, "Delete it; say what the thing is."),
        ("at the heart of", 2, "Say 'central to', or restructure."),
        ("in the heart of", 2, "Give the street, district or distance."),
        ("the power of", 2, "Say what it does."),
        ("the art of", 2, "Say 'how to'."),
        ("the magic of", 2, "Say what happens."),
        ("the perfect blend of", 2, "Name the two things and the proportion.", "rx:(?:the |a )?perfect (?:blend|balance|combination|mix) (?:of|between)"),
        ("a feast for the senses", 3, "Describe one smell, one sound, one taste."),
        ("deep dive", 3, "Say 'a close look', or just begin."),
        ("dive into", 3, "Say 'look at', or just begin.", "rx:div(?:e|es|ed|ing) (?:deep(?:er)? |right |straight |headfirst )?in(?:to)?"),
    ]),
    (W_TRAVEL, [
        ("nestled", 2, "Say where it is: the road, the distance, the neighbour.", "rx:nestl(?:ed|es|e|ing)"),
        ("bustling", 2, "Say what is going on there: who, how many, what noise."),
        ("vibrant", 2, "Describe the colour, the noise or the crowd."),
        ("rich history", 2, "Give a date and an event.", "rx:rich (?:history|heritage|cultural|culture|tradition)"),
        ("picturesque", 2, "Describe what you see."),
        ("quaint", 1, "Describe it."),
        ("oasis of", 2, "Describe the place."),
        ("haven", 1, "Say what it offers.", "rx:havens? (?:for|of)"),
        ("steeped in", 2, "Give a date and an event."),
        ("off the beaten path", 2, "Say how far it is and how you get there.", "rx:off the beaten (?:path|track)"),
    ]),
    (W_CONNECT, [
        ("Moreover,", 2, "Use 'and', or start the sentence with its subject.", "^"),
        ("Furthermore,", 2, "Use 'and', or start the sentence with its subject.", "^"),
        ("Additionally,", 2, "Use 'also', or start the sentence with its subject.", "^"),
        ("In addition,", 2, "Use 'also', or drop it.", "^"),
        ("Consequently,", 2, "Use 'so'.", "^"),
        ("Nevertheless,", 2, "Use 'but' or 'still'.", "^"),
        ("Nonetheless,", 2, "Use 'but' or 'still'.", "^"),
        ("Notably,", 2, "Drop it; if it is notable the reader will notice.", "^"),
        ("Importantly,", 2, "Drop it and say why it matters.", "^"),
        ("Ultimately,", 2, "Drop it; state the conclusion.", "^"),
        ("Essentially,", 2, "Drop it.", "^"),
        ("Fundamentally,", 2, "Drop it.", "^"),
        ("Interestingly,", 2, "Drop it; let the fact be interesting.", "^"),
        ("Indeed,", 2, "Drop it.", "^"),
        ("Overall,", 2, "Drop it; state the conclusion.", "^"),
        ("Thus,", 2, "Use 'so'.", "^"),
        ("Hence,", 2, "Use 'so'.", "^"),
        ("As such,", 2, "Use 'so'.", "^"),
        ("To that end,", 2, "Drop it.", "^"),
        ("That said,", 2, "Use 'but'.", "rx:that (?:being )?said,"),
        ("With that in mind,", 2, "Drop it.", "rx:with (?:that|this) in mind,"),
        ("First and foremost", 2, "Say 'first'."),
        ("Last but not least", 3, "Say 'last', or just give the item."),
        ("As a result,", 1, "Use 'so'.", "^"),
        ("In other words,", 1, "Say it clearly the first time.", "^"),
        ("On the other hand,", 1, "Use 'but'.", "^"),
        ("moreover", 1, "Use 'and'."),
        ("furthermore", 1, "Use 'and'."),
        ("additionally", 1, "Use 'also'."),
    ]),
    (W_HEDGE, [
        ("it's worth noting", 3, "Delete the phrase and state the thing.", "rx:it(?:['’]s| is) (?:also |certainly )?worth (?:noting|mentioning|pointing out|remembering|considering)"),
        ("it is important to note", 3, "Delete the phrase and state the thing.",
         "rx:it(?:['’]s| is) (?:also |very |equally )?(?:important|essential|crucial|vital|worthwhile|key) to (?:note|remember|understand|recognise|recognize|mention|consider|keep in mind|acknowledge)"),
        ("arguably", 2, "Make the argument or drop the claim."),
        ("undoubtedly", 2, "Give the evidence."),
        ("undeniably", 2, "Give the evidence."),
        ("without a doubt", 2, "Give the evidence."),
        ("there's no denying", 2, "Give the evidence.", "rx:there(?:['’]s| is) no denying"),
        ("it's no secret that", 2, "Delete the phrase.", "rx:it(?:['’]s| is) no (?:secret|surprise|wonder) (?:that)?"),
        ("it goes without saying", 2, "Then do not say it; or say it plainly."),
        ("needless to say", 2, "Delete the phrase."),
        ("generally speaking", 2, "Say when it holds and when it does not."),
        ("in many cases", 1, "Say which cases."),
        ("to some extent", 1, "Say how much."),
        ("can be a great way to", 2, "Say what it does.", "rx:(?:can|could|may|might) be an? (?:great|good|excellent|effective|powerful|wonderful|fantastic) way to"),
    ]),
    (W_FILLER, [
        ("when it comes to", 2, "Start the sentence with the subject."),
        ("at the end of the day", 2, "Delete it."),
        ("in terms of", 1, "Rewrite with the actual preposition: 'in', 'for', 'on'."),
        ("in order to", 1, "Say 'to'."),
        ("due to the fact that", 2, "Say 'because'."),
        ("the fact of the matter", 2, "Delete it."),
        ("the world of", 2, "Just name the subject."),
        ("a wide range of", 2, "Name them, or give the count.", "rx:an? (?:wide|broad|vast|diverse|whole|full) (?:range|variety|selection|spectrum) of"),
        ("a variety of", 1, "Name them, or give the count."),
        ("a host of", 1, "Name them, or give the count."),
        ("plays a crucial role", 3, "Say what it does.", "rx:play(?:s|ed|ing)? an? (?:crucial|vital|pivotal|key|critical|significant|important|essential|major|central|integral|fundamental) (?:role|part)"),
        ("plays a role", 1, "Say what it does.", "rx:play(?:s|ed|ing)? a (?:role|part) in"),
        ("stands out", 1, "Say what is different about it.", "rx:st(?:and|ands|ood|anding) out"),
        ("sets it apart", 2, "Name the difference.", "rx:set(?:s|ting)? (?:it|us|them|you|this|him|her|[A-Z][a-z]+) apart"),
        ("in this day and age", 2, "Delete it, or give the year."),
        ("now more than ever", 2, "Say what changed, and when.", "rx:(?:now )?more (?:important |relevant |critical )?than ever(?: before)?"),
        ("has never been easier", 2, "Say how easy: steps, minutes, price.", "rx:(?:has|have) never been (?:easier|simpler|more (?:important|critical|accessible|relevant))"),
        ("like never before", 3, "Say what is different from before."),
        ("the possibilities are endless", 3, "Give two real possibilities.", "rx:(?:the )?(?:possibilities|opportunities|options) are (?:truly |virtually |practically )?(?:endless|limitless)"),
        ("the sky's the limit", 2, "Give the actual limit.", "rx:the sky(?:['’]s| is) the limit"),
        ("the choice is yours", 2, "Recommend one."),
        ("only time will tell", 2, "Say what you expect and why."),
        ("the future looks bright", 2, "Say what is planned and when.", "rx:the future (?:is|looks|seems|remains) (?:bright|promising|exciting)"),
        ("exciting times", 2, "Say what is happening."),
        ("poised to", 2, "Say what will happen and when."),
        ("as mentioned earlier", 2, "Do not refer back; the reader has just read it.", "rx:as (?:mentioned|noted|discussed|stated|outlined) (?:earlier|above|before|previously)"),
        ("as we've seen", 2, "Do not refer back.", "rx:as we(?:['’]ve| have) (?:seen|discussed|explored|covered)"),
        ("key takeaways", 2, "Fold the substance into the prose.", "rx:key takeaways?"),
        ("peace of mind", 1, "Say what the reader no longer has to worry about."),
        ("one of the most", 1, "Give the ranking, or say what it is."),
        ("key (as filler adjective)", 1, "Say why it matters, or drop 'key'.",
         "rx:key (?:factor|benefit|feature|aspect|element|component|consideration|insight|player|driver|point|step|ingredient|area|difference|reason|advantage|strateg(?:y|ie))s?"),
    ]),
    (W_OPENER, [
        ("in today's", 3, "Delete the opener and start with the actual point.", "rx:in today['’]s"),
        ("fast-paced", 3, "Delete it."),
        ("ever-evolving", 3, "Say what changed, and when."),
        ("ever-changing", 3, "Say what changed, and when."),
        ("ever-growing", 2, "Give the growth figure.", "rx:ever-(?:growing|expanding|increasing|present)"),
        ("in the digital age", 3, "Delete it.", "rx:in (?:the|this|our) (?:digital|modern|information|internet|ai) (?:age|era|world)"),
        ("gone are the days", 3, "Say what people do now."),
        ("let's face it", 2, "Delete it; state the fact.", "rx:let(?:['’]s| us) face it"),
        ("have you ever wondered", 2, "Answer the question instead of asking it.", "rx:(?:have you )?ever wondered"),
        ("picture this", 2, "Describe the scene without announcing it."),
        ("we've all been there", 2, "Describe the one time it happened to you.", "rx:we(?:['’]ve| have) all been there"),
        ("you're not alone", 2, "Give the figure for how many people.", "rx:you(?:['’]re| are) not alone"),
        ("sound familiar?", 2, "Delete it."),
        ("here's the thing", 2, "Delete it and say the thing.", "rx:here(?:['’]s| is) the thing"),
        ("the best part?", 2, "Delete the question; state the benefit.", "rx:(?:and )?the (?:best|worst|hard|hardest|scary|exciting|good|bad) (?:part|news|thing)\\?"),
        ("buckle up", 3, "Delete it."),
        ("let's dive in", 3, "Delete it; the next paragraph is the dive.", "rx:let(?:['’]s| us) (?:dive|jump|dig|get) (?:right |straight )?in(?:to it)?(?![a-z])"),
        ("without further ado", 3, "Delete it."),
    ]),
    (W_ASSIST, [
        ("as an AI", 3, "Remove the sentence."),
        ("language model", 3, "Remove the sentence."),
        ("certainly!", 3, "Remove it.", "rx:(?:certainly|absolutely|of course|sure thing)!"),
        ("great question", 3, "Remove it."),
        ("I hope this helps", 3, "Remove it.", "rx:i hope (?:this|that) (?:helps|was helpful|email finds you well)"),
        ("happy to help", 2, "Remove it."),
        ("feel free to", 1, "Say 'you can', or give the instruction."),
        ("don't hesitate to", 2, "Give the phone number or the link.", "rx:(?:don['’]t|do not) hesitate to"),
        ("let's explore", 3, "Delete it and explain.", "rx:let(?:['’]s| us) (?:explore|take a (?:closer )?look|examine|unpack|discuss|talk about)"),
        ("we will explore", 3, "Delete it and explain.", "rx:we(?:['’]ll| will) (?:explore|look at|examine|discuss|cover|walk you through|delve)"),
        ("in this article", 2, "Never announce the piece inside the piece.", "rx:in this (?:article|blog(?: post)?|post|guide|piece|section),? (?:we|i|you)(?:['’]ll| will)?"),
        ("this article will", 3, "Never announce the piece inside the piece.", "rx:this (?:article|blog(?: post)?|post|guide|piece) (?:will|aims to|explores|covers|delves)"),
        ("read on to", 2, "Delete it.", "rx:(?:read on|keep reading|read more) to (?:find out|learn|discover|see)"),
        ("in conclusion", 3, "Just conclude; the reader can see it is the end."),
        ("to conclude", 2, "Just conclude."),
        ("to summarise", 2, "Do not summarise what the reader has just read.", "rx:to summari[sz]e"),
        ("look no further", 3, "Say what you sell."),
        ("we've got you covered", 2, "Say what you provide.", "rx:(?:we(?:['’]ve| have) )?got you covered"),
        ("rest assured", 2, "Give the guarantee."),
        ("stay tuned", 1, "Give the date."),
    ]),
    (W_HYPE, [
        ("say goodbye to", 3, "Say what stops happening, and how.", "rx:say (?:goodbye|farewell|hello|bye) to"),
        ("take your X to the next level", 3, "Say what improves and by how much.", "rx:(?:tak(?:e|es|ing)|bring(?:s|ing)?) [^.,;!?]{1,40}? to the next level"),
        ("to the next level", 3, "Say what improves and by how much."),
        ("level up", 2, "Say what improves.", "rx:level(?:s|ed|ling|ing)? up"),
        ("transform your", 2, "Say what will be different afterwards.", "rx:transform(?:s|ing)? (?:your|the way you)"),
        ("stay ahead of the curve", 3, "Say what to do this month.", "rx:(?:stay(?:s|ing)?|keep(?:s|ing)?|get(?:s|ting)?) ahead of the (?:curve|competition|game|pack)"),
        ("what are you waiting for", 3, "Give the price or the deadline."),
        ("don't miss out", 2, "Give the deadline or the stock count.", "rx:(?:don['’]t|do not) miss (?:out|this|your chance)"),
        ("limited time only", 1, "Give the end date."),
        ("act now", 2, "Give the deadline."),
        ("the ultimate guide", 2, "Say what the guide covers.", "rx:(?:the|your) (?:ultimate|definitive|complete|essential) guide"),
        ("the secret to", 2, "State the method.", "rx:the (?:secret|key|trick) to (?:success|unlocking|mastering)"),
        ("proven strategies", 2, "Say who proved them, and where.", "rx:proven (?:strategies|tips|ways|methods|techniques|tactics)"),
        ("tips and tricks", 2, "Give the tips."),
        ("master the art of", 3, "Say 'learn to'.", "rx:master(?:s|ed|ing)? the art of"),
        ("your go-to", 2, "Say what it is for.", "rx:(?:your|the|my|our) go-to"),
        ("hassle-free", 2, "Say what the customer does not have to do."),
        ("truly", 1, "Delete it."),
        ("incredibly", 1, "Delete it, or give the measure."),
    ]),
    (W_VAGUE, [
        ("various", 1, "Name them."),
        ("numerous", 1, "Give the number."),
        ("countless", 1, "Give the number, or say 'many'."),
        ("significant", 1, "Give the figure.", "rx:significant(?:ly)?"),
        ("substantial", 1, "Give the figure.", "rx:substantial(?:ly)?"),
        ("optimal", 1, "Say 'best', and best for what.", "rx:optimal(?:ly)?"),
        ("a range of", 1, "Name them."),
        ("many people", 1, "Say who, or how many."),
        ("studies show", 2, "Name the study, the year and the figure.", "rx:(?:studies|research|experts|statistics) (?:show|shows|suggest|suggests|say|agree|have shown|indicate|indicates)"),
    ]),
    (W_CORP, [
        ("synergy", 3, "Say what the two things do together.", "rx:synerg(?:y|ies|istic)"),
        ("paradigm shift", 3, "Say what changed."),
        ("low-hanging fruit", 2, "Name the easy job."),
        ("circle back", 2, "Say 'reply' or 'return to', with a date."),
        ("move the needle", 2, "Give the metric and the change.", "rx:mov(?:e|es|ed|ing) the needle"),
        ("thought leader", 2, "Say what they have done.", "rx:thought leader(?:s|ship)?"),
        ("best practices", 1, "Describe the practice."),
        ("value proposition", 2, "Say what the customer gets."),
        ("pain points", 2, "Name the problem.", "rx:pain points?"),
        ("touch base", 2, "Say 'call' or 'email'."),
        ("stakeholders", 1, "Name the people."),
        ("ecosystem (figurative)", 2, "Name the products or companies.", "rx:(?:digital|business|partner|product|startup|tech|content|software|brand) ecosystems?"),
    ]),
    (W_SOCIAL, [
        ("thrilled to announce", 2, "Start with the news.", "rx:(?:i['’]m|i am|we['’]re|we are)? ?(?:thrilled|excited|delighted|proud|pleased|stoked) to (?:announce|share|introduce|reveal|unveil)"),
        ("humbled", 2, "Start with the news.", "rx:(?:humbled|honou?red) (?:to|and|by)"),
        ("let that sink in", 3, "Delete it."),
        ("read that again", 3, "Delete it."),
        ("unpopular opinion", 2, "State the opinion and defend it.", "rx:(?:unpopular opinion|hot take)"),
        ("stop scrolling", 2, "Open with the thing worth stopping for."),
    ]),
]

# Entries in the older humanity scanner (cgm.content.LEXICON) that are too loose for a blocking gate: covered here by narrower patterns.
_SKIP_OLD = set(["i cannot", "key", "in the ever", "realm of", "landscape of", "navigating the", "unlock the", "embark on", "embark upon", "delving",
                 "leveraging", "harnessing", "elevating", "utilise", "seamlessly", "revolutionise", "meticulously", "underscores", "game changer",
                 "it is worth noting", "it's worth noting", "it is important to note", "let us explore", "in this article, we will", "this blog will",
                 "plays a vital role", "synergies", "certainly!", "ultimately", "essentially", "fundamentally", "notably", "importantly", "consequently",
                 "nevertheless", "showcasing", "that being said", "vital", "crucial"])


def _verb_rx(term):
    first, _, rest = term.partition(" ")
    if first.endswith("e"):
        rx = re.escape(first[:-1]) + "(?:e|es|ed|ing)"
    else:
        rx = re.escape(first) + "(?:s|ed|ing)?"
    return rx + (" " + _plain_rx(rest) if rest else "")


def _plain_rx(term):
    rx = re.escape(term.lower())
    rx = rx.replace("'", "['’]").replace("\\-", "[- ]?").replace("\\ ", " ").replace(" ", "\\s+")
    return rx


def build():
    """→ [{term, severity, why, fix, rx (source), opener (bool)}] — the full lexicon, the older scanner's leftovers merged in."""
    out, seen = [], set()
    for why, entries in FAMILIES:
        for e in entries:
            term, sev, fix = e[0], e[1], e[2]
            mode = e[3] if len(e) > 3 else ""
            opener = mode == "^"
            if mode.startswith("rx:"):
                rx = mode[3:].replace(" ", "\\s+")
            elif mode == "v":
                rx = _verb_rx(term.lower())
            elif mode == "s":
                rx = _plain_rx(term) + "s?"
            elif opener:
                rx = _plain_rx(term.rstrip(",")) + "(?=,|\\s)"
            else:
                rx = _plain_rx(term)
            key = term.lower()
            if key in seen:
                continue
            seen.add(key)
            out.append({"term": term, "severity": sev, "why": why, "fix": fix, "rx": rx, "opener": opener})
    try:
        from cgm.content import LEXICON as OLD
    except Exception:
        OLD = []
    compiled = [re.compile(r"(?<![a-z0-9])(?:%s)(?![a-z0-9])" % e["rx"], re.I) for e in out]
    last_why = ""
    for term, sev, why in OLD:
        if not why.startswith("As above"):
            last_why = why
        t = term.lower()
        if t in seen or t in _SKIP_OLD or any(c.fullmatch(t) for c in compiled):
            continue
        seen.add(t)
        out.append({"term": term, "severity": min(sev, 2), "why": W_FILLER if sev < 3 else W_GRAND, "fix": last_why, "rx": _plain_rx(term), "opener": False})
    return out
