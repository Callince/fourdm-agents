"""A tea brand and two competitors as cached sites, for the tests of site, style, compmap and products. No network."""
from cgm.site import _write

B = "https://www.nilgirileaf.example"
C0 = "https://www.steepwell.example"
C1 = "https://www.chaicrate.example"


def page(url, kind, title, text, h1=None, h2=None, h3=None, meta="", links=None, ld=None, prices=None, schema=None, words=None):
    return {"url": url, "status": 200, "kind": kind, "title": title, "meta_description": meta, "h1": h1 or [title.split(" | ")[0]], "h2": h2 or [], "h3": h3 or [],
            "text": text, "word_count": words if words is not None else len(text.split()), "internal_links": links or [], "ld_products": ld or [],
            "prices": prices or [], "schema_types": schema or [], "lang": "en"}


BRAND_PAGES = [
    page(B + "/", "home", "Nilgiri Leaf | Single-estate tea from the Blue Mountains",
         "We grow tea on one estate above Coonoor, at 1,900 metres, and we have done so since 1974. Every leaf in our tins was plucked by hand on our own slopes. "
         "Our pickers work in the cool of the morning, when the leaf is still wet with mist, and the day's harvest is withered, rolled and fired before nightfall. "
         "Nothing is blended in from elsewhere. That is why the colour in your cup is bright and the flavour stays clean, even without milk. "
         "We sell directly to people who drink our tea, so the price you pay goes to the estate and not to a chain of traders. Shop now and taste the difference a single hillside makes.",
         h2=["Tea from one estate", "Plucked by hand, fired the same day", "Our best-loved teas"],
         links=[{"url": B + "/products/frost-tea", "text": "Winter Frost Tea"}, {"url": B + "/products/breakfast-blend", "text": "Estate Breakfast Tea"},
                {"url": B + "/blogs/journal/how-to-brew-nilgiri-black-tea", "text": "How to brew Nilgiri black tea"}, {"url": B + "/cart", "text": "Cart"},
                {"url": B + "/collections/all", "text": "Shop now"}]),
    page(B + "/about-us", "about", "Our story | Nilgiri Leaf",
         "My grandfather bought the first forty acres in 1974 with a loan he was told he would never repay. He repaid it in nine years. "
         "The estate is now run by the third generation of our family, and most of the people who work here were born within sight of the factory chimney. "
         "We pay above the plantation wage, we run a crèche and a primary school, and we have not sprayed a synthetic pesticide since 2009. "
         "None of this is unusual to us. It is simply how the estate has always been organised. We would rather show you than tell you, so visitors are welcome between October and March.",
         h2=["Three generations on one hillside", "How we look after our people"]),
    page(B + "/blogs/journal/how-to-brew-nilgiri-black-tea", "blog", "How to brew Nilgiri black tea | Nilgiri Leaf",
         "Published 14 March 2026. Nilgiri black tea is forgiving, but a few habits make a clear difference. Use water just off the boil, about 95 degrees. "
         "Measure one level teaspoon of leaf for each cup and one for the pot. Steep for three minutes. Do you take milk? Then give it four. "
         "Longer than that and the liquor turns flat rather than strong, because Nilgiri leaf is low in the tannins that make Assam tea so brisk. "
         "We always warm the pot first. It is a small thing, yet the tea holds its heat and its flavour for a second cup. If your water is hard, a filter jug helps more than any expensive kettle.",
         h2=["Water temperature and timing", "How much leaf to use", "Should you add milk?"]),
    page(B + "/blogs/journal/what-is-frost-tea", "blog", "What is frost tea? | Nilgiri Leaf",
         "Frost tea is made only in January and February, when night temperatures on the upper slopes fall close to zero. The cold slows the bush almost to a standstill. "
         "The few leaves it does produce are small and dense, and they are full of the sugars the plant makes to protect itself. We pluck them before sunrise. "
         "By ten o'clock the frost has gone and so has the character we are after. The tea that results is pale gold, with a scent of honey and cut grass. "
         "It was once kept back for the estate manager's table. We now sell about four hundred kilograms a year, and it is usually gone by May.",
         h2=["Why the cold matters", "How frost tea tastes", "When it is available"]),
    page(B + "/blogs/journal/storing-loose-leaf-tea", "blog", "Storing loose leaf tea at home | Nilgiri Leaf",
         "Tea has four enemies: light, air, moisture and strong smells. A tin with a tight lid deals with all of them. Keep it in a cupboard, away from the hob and the spice rack. "
         "We are often asked whether tea should be kept in the fridge. It should not, because every time the tin is opened condensation forms on the cold leaf. "
         "Black tea stored well will stay lively for about eighteen months. Green tea is at its best within a year. Write the date on the tin when you open it. "
         "If a tea has lost its aroma it is still safe to drink, and it makes a good base for iced tea with lemon and a little sugar.",
         h2=["The four enemies of tea", "Should tea go in the fridge?", "How long tea keeps"]),
    page(B + "/blogs/journal/a-year-on-the-estate", "blog", "A year on the estate | Nilgiri Leaf",
         "The estate year begins with pruning in late winter, when a fifth of our bushes are cut back hard to keep them vigorous. The first flush follows the March showers. "
         "It is light and floral, and it is the tea our family drinks at home. The monsoon arrives in June and the hills disappear into cloud for weeks. "
         "Growth is fast then, and the leaf is used for our everyday breakfast tea. By October the rain eases and the second flush brings more body and a deeper colour. "
         "Then the nights turn cold, the frost teas are made, and the cycle starts again. I have watched forty of these years and I am still surprised by how different each one is.",
         h2=["Pruning and first flush", "The monsoon months", "Autumn and the frost season"]),
    page(B + "/products/frost-tea", "product", "Winter Frost Tea 100 g | Nilgiri Leaf",
         "Winter Frost Tea is plucked before sunrise in January from our highest field. It brews a pale gold cup with a scent of honey. "
         "Each tin holds 100 grams, which makes about fifty cups. Best without milk. Limited to four hundred kilograms a year. ₹ 650. Add to cart.",
         meta="Winter Frost Tea: a rare Nilgiri winter harvest, plucked before sunrise in January. 100 g tin, about fifty cups.",
         ld=[{"name": "Winter Frost Tea 100 g", "price": 650.0, "currency": "INR", "source": "schema.org"}], prices=[{"text": "₹ 650", "currency": "INR", "value": 650.0}], schema=["Product"]),
    page(B + "/collections/black-tea/products/breakfast-blend", "product", "Estate Breakfast Tea 250 g | Nilgiri Leaf",
         "Estate Breakfast Tea is our everyday black tea, made from monsoon leaf for a strong cup that takes milk well. "
         "The 250 gram pouch makes about one hundred and twenty cups. Brew it for four minutes with water just off the boil. ₹ 380. Add to cart.",
         h1=["Estate Breakfast Tea 250 g"], prices=[{"text": "₹ 380", "currency": "INR", "value": 380.0}]),
    page(B + "/collections/green-tea/products/highgrown-green", "product", "Highgrown Green Tea 100 g | Nilgiri Leaf",
         "Highgrown Green Tea is pan-fired within hours of plucking, so it keeps a fresh, grassy flavour and a clear green colour. Brew it cool, at 80 degrees, for two minutes. "
         "A good green tea for people who find most of them bitter.",
         h1=["Highgrown Green Tea 100 g"]),
    page(B + "/collections/all", "product", "All teas | Nilgiri Leaf", "Winter Frost Tea. Estate Breakfast Tea. Highgrown Green Tea. Free delivery over ₹ 999.",
         h1=["All teas"], prices=[{"text": "₹ 999", "currency": "INR", "value": 999.0}]),
    page(B + "/contact", "contact", "Contact us | Nilgiri Leaf", "", h1=["Contact us"]),
]

COMP0_PAGES = [
    page(C0 + "/", "home", "Steepwell — Loose Leaf Tea, Delivered Fresh",
         "You deserve better tea. We're a small team of tea nerds who source loose leaf from growers we've actually met, and we ship it within a week of roasting. "
         "Don't know where to start? Take our two-minute quiz and we'll match you with a tea you'll love. You can pause or cancel your subscription whenever you like. "
         "It's that simple! Shop now, or sign up for the newsletter and get 10% off your first order.",
         h2=["Tea You'll Actually Finish", "How Steepwell Works", "Our Favorite Teas This Month"],
         links=[{"url": C0 + "/blog/how-to-brew-black-tea", "text": "How to Brew Black Tea"}, {"url": C0 + "/login", "text": "Log in"}]),
    page(C0 + "/blog/how-to-brew-black-tea", "blog", "How to Brew Black Tea: 7 Steps to a Better Cup (2026)",
         "If your black tea tastes bitter, you're probably doing one of three things wrong. You're using water that's too hot, you're steeping too long, or you're using too much leaf. "
         "Here's how to fix it. Start with fresh, filtered water and heat it to 205 degrees. Use one teaspoon per cup. Set a timer for three minutes and don't walk away. "
         "Want it stronger? Add more leaf, not more time. That's the single most useful thing we can tell you. Milk and sugar are up to you, and nobody here will judge. "
         "Once you've got the basics, try a cold brew: it's sweeter, smoother, and nearly impossible to mess up. You'll never go back to tea bags.",
         h2=["1. Start With Good Water", "2. Get the Temperature Right", "3. Measure Your Leaf", "4. Time Your Steep", "Should You Add Milk to Black Tea?", "How to Cold Brew Black Tea"],
         h3=["Water temperature chart", "Common mistakes"], words=1450),
    page(C0 + "/blog/black-tea-vs-green-tea", "blog", "Black Tea vs Green Tea: What's the Difference?",
         "Black tea and green tea come from the same plant. What's different is what happens after the leaf is picked. Green tea is heated right away, which keeps it green and grassy. "
         "Black tea is rolled and left to oxidize, and that's what gives it color, body and that malty flavor. Which one has more caffeine? It's closer than you'd think. "
         "A cup of black tea has about 50 milligrams and a cup of green has about 30. If you're sensitive to caffeine, you'll want to steep for less time. "
         "Both are good for you, and we're not going to pretend one of them is a miracle. Drink the one you enjoy.",
         h2=["Same Plant, Different Process", "Caffeine in Black Tea vs Green Tea", "Health Benefits of Black Tea", "Which Tea Should You Drink?"], words=1120),
    page(C0 + "/blog/how-to-store-tea", "blog", "How to Store Loose Leaf Tea So It Stays Fresh",
         "You've spent good money on good tea, so don't leave it in a paper bag on the counter. Tea goes stale when it meets air, light, heat or moisture. "
         "An airtight tin in a cool, dark cupboard is all you need. Don't keep it in the fridge and don't keep it next to your coffee. "
         "How long does tea last? Most black teas are great for two years. Green teas fade faster, so buy smaller amounts and drink them within six months. "
         "If you're not sure, smell it. Fresh tea smells like something. Stale tea smells like the cupboard.",
         h2=["Why Tea Goes Stale", "The Best Containers for Storing Tea", "How Long Does Tea Last?", "Should You Refrigerate Tea?"], words=980),
    page(C0 + "/blog/health-benefits-of-black-tea", "blog", "9 Health Benefits of Black Tea, According to Research",
         "Black tea won't cure anything, and we'd be lying if we said it would. But there's decent research behind a few modest claims. "
         "It's rich in polyphenols, which are the same family of antioxidants you'll find in red wine and dark chocolate. Regular tea drinkers tend to have slightly lower blood pressure. "
         "The caffeine is gentler than coffee because it's paired with L-theanine, so you're alert but not jittery. That's why so many of us reach for a cup in the afternoon. "
         "How much should you drink? Three to four cups a day is the range most studies look at. If you're pregnant, check with your doctor first.",
         h2=["1. It's Rich in Antioxidants", "2. It May Support Heart Health", "3. Caffeine Without the Jitters", "How Much Black Tea Should You Drink?"], words=1680),
    page(C0 + "/products/everyday-assam", "product", "Everyday Assam Black Tea | Steepwell",
         "Everyday Assam is the tea we drink every morning. It's bold, malty and great with milk. You'll get about 40 cups from each bag. $14.",
         ld=[{"name": "Everyday Assam Black Tea", "price": 14.0, "currency": "USD", "source": "schema.org"}]),
]

COMP1_PAGES = [
    page(C1 + "/", "home", "Chai Crate: Indian Tea Subscription Boxes",
         "Chai Crate is a monthly tea subscription that was founded in Bengaluru in 2019. Each box is curated by our tasters and contains four teas selected from estates across India. "
         "Detailed brewing notes are included with every tea. Boxes are dispatched on the first working day of each month and are delivered within five days. "
         "Subscriptions can be paused at any time. Gift subscriptions are available for three, six or twelve months.",
         h2=["How the Subscription Works", "This Month's Box", "Gift a Subscription"]),
    page(C1 + "/blog/how-to-brew-black-tea-perfectly", "blog", "How to Brew Black Tea Perfectly: The Complete Guide",
         "Black tea is produced in almost every tea-growing region of India, and each region requires a slightly different approach. Assam teas are characterised by a strong, malty liquor. "
         "They should be brewed with boiling water for four to five minutes and are usually taken with milk. Darjeeling teas are lighter and are best brewed at 90 degrees for three minutes. "
         "Nilgiri teas are considered the most versatile. They can be brewed hot or iced, and they are rarely bitter. A ratio of two grams of leaf per 150 millilitres of water is recommended. "
         "The teapot should be warmed before the leaf is added. Water quality is frequently overlooked, although it accounts for more than ninety-eight per cent of the cup.",
         h2=["Water Temperature for Black Tea", "Steeping Time by Region", "Should You Add Milk to Black Tea?", "Common Brewing Mistakes"], words=2100),
    page(C1 + "/blog/health-benefits-black-tea", "blog", "Health Benefits of Black Tea: What the Evidence Says",
         "The health benefits of black tea have been studied extensively over the past three decades. Black tea is rich in theaflavins, which are formed when the leaf is oxidised. "
         "A modest reduction in blood pressure has been observed in several controlled trials. The caffeine content of a cup is approximately half that of filter coffee. "
         "Claims regarding weight loss are not supported by strong evidence and should be treated with caution. Three cups per day is the quantity most commonly associated with benefit.",
         h2=["Antioxidants in Black Tea", "Black Tea and Heart Health", "Caffeine in Black Tea", "How Much Black Tea Should You Drink?"], words=1890),
    page(C1 + "/blog/storing-tea-guide", "blog", "How to Store Tea: A Practical Guide",
         "Tea should be stored in an opaque, airtight container and kept away from heat. Refrigeration is not recommended, because condensation is formed when the container is opened. "
         "Black tea can be kept for up to two years if it is stored correctly. Green tea should be consumed within twelve months. "
         "Strongly scented foods should not be stored nearby, as tea absorbs odours readily.",
         h2=["The Best Containers for Storing Tea", "How Long Does Tea Last?", "Should You Refrigerate Tea?"], words=760),
    page(C1 + "/about", "about", "About Chai Crate",
         "Chai Crate was established by two former tea auctioneers who had observed that the finest Indian teas were rarely offered to Indian consumers. "
         "The majority of premium leaf was exported, and what remained was sold without any indication of its origin. Each tea in a Chai Crate box is therefore identified by estate, "
         "elevation and date of manufacture. Samples are evaluated every week by a panel of three tasters, and fewer than one in twenty is accepted. "
         "Growers are paid within fourteen days of delivery, which is considerably faster than the auction system permits. "
         "More than nine thousand subscribers are currently served from a single warehouse in Bengaluru.",
         h2=["Our Tasting Panel", "How Growers Are Paid"]),
]

SERP_PAGES = [
    page("https://www.teaadvice.example/brew-black-tea", "other", "How to Brew Black Tea (Step-by-Step) - Tea Advice",
         "Brewing black tea well comes down to water temperature, steeping time and the amount of leaf. Most black teas want water just off the boil and three to five minutes.",
         h2=["Water Temperature for Black Tea", "How Long to Steep Black Tea", "Should You Add Milk to Black Tea?"], words=1300),
    page(B + "/blogs/journal/how-to-brew-nilgiri-black-tea", "blog", "How to brew Nilgiri black tea | Nilgiri Leaf", "Nilgiri black tea is forgiving.", words=120),
]


def build(cache_dir, brand=True, comps=True, serp=True):
    if brand:
        _write(cache_dir, "brand", "Nilgiri Leaf", B, "scrapy", BRAND_PAGES, [], [])
    if comps:
        _write(cache_dir, "comp-0", "Steepwell", C0, "requests", COMP0_PAGES, [], [])
        _write(cache_dir, "comp-1", "Chai Crate", C1, "requests", COMP1_PAGES, [], [])
    if serp:
        _write(cache_dir, "serp", "Search results", SERP_PAGES[0]["url"], "requests", SERP_PAGES, [], [])
    return cache_dir
