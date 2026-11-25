// Source register (spec 4.2) and platform coverage register (spec 7.12).
// Lean and factuality stay "unrated" until the published methodology rates them;
// the register says so rather than inventing a score.
import { q } from './db.js';

const S = (id, name, host, owner, region, language, feeds, extra = {}) =>
  ({ id, name, host, kind: 'news', owner, lean: 'unrated', language, region, country: extra.country || 'IN', factuality: null, wire: 0, licence: 'link-and-summarise', feeds, ...extra });

export const REGISTER = [
  S('thehindu', 'The Hindu', 'www.thehindu.com', 'THG Publishing', 'National (Chennai)', 'en', [
    'https://www.thehindu.com/news/national/feeder/default.rss', 'https://www.thehindu.com/business/feeder/default.rss',
    'https://www.thehindu.com/news/international/feeder/default.rss', 'https://www.thehindu.com/sci-tech/feeder/default.rss',
    'https://www.thehindu.com/sport/feeder/default.rss', 'https://www.thehindu.com/news/national/tamil-nadu/feeder/default.rss',
    'https://www.thehindu.com/news/national/karnataka/feeder/default.rss', 'https://www.thehindu.com/news/national/kerala/feeder/default.rss',
    'https://www.thehindu.com/news/national/telangana/feeder/default.rss', 'https://www.thehindu.com/news/cities/chennai/feeder/default.rss']),
  S('indianexpress', 'The Indian Express', 'indianexpress.com', 'Indian Express Group', 'National (Delhi)', 'en', [
    'https://indianexpress.com/section/india/feed/', 'https://indianexpress.com/section/business/feed/',
    'https://indianexpress.com/section/world/feed/', 'https://indianexpress.com/section/cities/feed/',
    'https://indianexpress.com/section/political-pulse/feed/']),
  S('ndtv', 'NDTV', 'www.ndtv.com', 'AMG Media Networks', 'National (Delhi)', 'en', [
    'https://feeds.feedburner.com/ndtvnews-top-stories', 'https://feeds.feedburner.com/ndtvnews-india-news',
    'https://feeds.feedburner.com/ndtvnews-world-news', 'https://feeds.feedburner.com/ndtvprofit-latest']),
  S('ndtvprofit', 'NDTV Profit', 'www.ndtvprofit.com', 'AMG Media Networks', 'National (Mumbai)', 'en', []),
  S('toi', 'The Times of India', 'timesofindia.indiatimes.com', 'Bennett, Coleman & Co.', 'National (Mumbai)', 'en', [
    'https://timesofindia.indiatimes.com/rssfeedstopstories.cms', 'https://timesofindia.indiatimes.com/rssfeeds/-2128936835.cms',
    'https://timesofindia.indiatimes.com/rssfeeds/1898055.cms', 'https://timesofindia.indiatimes.com/rssfeeds/296589292.cms']),
  S('et', 'The Economic Times', 'economictimes.indiatimes.com', 'Bennett, Coleman & Co.', 'National (Mumbai)', 'en', [
    'https://economictimes.indiatimes.com/rssfeedstopstories.cms']),
  S('ht', 'Hindustan Times', 'www.hindustantimes.com', 'HT Media', 'National (Delhi)', 'en', [
    'https://www.hindustantimes.com/feeds/rss/india-news/rssfeed.xml', 'https://www.hindustantimes.com/feeds/rss/business/rssfeed.xml',
    'https://www.hindustantimes.com/feeds/rss/world-news/rssfeed.xml', 'https://www.hindustantimes.com/feeds/rss/cities/rssfeed.xml']),
  S('mint', 'Mint', 'www.livemint.com', 'HT Media', 'National (Delhi)', 'en', [
    'https://www.livemint.com/rss/news', 'https://www.livemint.com/rss/markets', 'https://www.livemint.com/rss/politics', 'https://www.livemint.com/rss/companies']),
  S('indiatoday', 'India Today', 'www.indiatoday.in', 'Living Media India', 'National (Noida)', 'en', ['https://www.indiatoday.in/rss/1206578']),
  S('scroll', 'Scroll', 'scroll.in', 'Scroll Media', 'National (digital)', 'en', ['https://scroll.in/feed/']),
  S('thewire', 'The Wire', 'thewire.in', 'Foundation for Independent Journalism', 'National (digital)', 'en', ['https://thewire.in/rss']),
  S('theprint', 'ThePrint', 'theprint.in', 'Printline Media', 'National (digital)', 'en', ['https://theprint.in/feed/']),
  S('thequint', 'The Quint', 'www.thequint.com', 'Quintillion Media', 'National (digital)', 'en', ['https://www.thequint.com/stories.rss']),
  S('dte', 'Down To Earth', 'www.downtoearth.org.in', 'Centre for Science and Environment', 'National (digital)', 'en', ['https://www.downtoearth.org.in/rss/india']),
  S('onmanorama', 'Onmanorama', 'www.onmanorama.com', 'Malayala Manorama', 'Kerala', 'en', ['https://www.onmanorama.com/news/india.feeds.onmrss.xml']),
  S('telanganatoday', 'Telangana Today', 'telanganatoday.com', 'Namasthe Telangana group', 'Telangana', 'en', ['https://telanganatoday.com/feed']),
  S('bbc', 'BBC News', 'www.bbc.com', 'BBC', 'Global (London)', 'en', [
    'https://feeds.bbci.co.uk/news/world/asia/india/rss.xml', 'https://feeds.bbci.co.uk/news/world/rss.xml', 'https://feeds.bbci.co.uk/news/business/rss.xml'], { country: 'GB' }),
  S('bbctamil', 'BBC Tamil', 'www.bbc.com', 'BBC', 'Tamil Nadu', 'ta', ['https://feeds.bbci.co.uk/tamil/rss.xml'], { country: 'GB' }),
  S('bbchindi', 'BBC Hindi', 'www.bbc.com', 'BBC', 'Hindi belt', 'hi', ['https://feeds.bbci.co.uk/hindi/rss.xml'], { country: 'GB' }),
  S('bbctelugu', 'BBC Telugu', 'www.bbc.com', 'BBC', 'Andhra Pradesh, Telangana', 'te', ['https://feeds.bbci.co.uk/telugu/rss.xml'], { country: 'GB' }),
  S('guardian', 'The Guardian', 'www.theguardian.com', 'Guardian Media Group', 'Global (London)', 'en', ['https://www.theguardian.com/world/india/rss'], { country: 'GB' }),
  S('aljazeera', 'Al Jazeera', 'www.aljazeera.com', 'Al Jazeera Media Network', 'Global (Doha)', 'en', ['https://www.aljazeera.com/xml/rss/all.xml'], { country: 'QA' }),
  S('dw', 'DW', 'www.dw.com', 'Deutsche Welle', 'Global (Bonn)', 'en', ['https://rss.dw.com/rdf/rss-en-all'], { country: 'DE' }),
  S('france24', 'France 24', 'www.france24.com', 'France Médias Monde', 'Global (Paris)', 'en', ['https://www.france24.com/en/rss'], { country: 'FR' }),
  S('npr', 'NPR', 'www.npr.org', 'National Public Radio', 'Global (Washington)', 'en', ['https://feeds.npr.org/1001/rss.xml'], { country: 'US' }),
  // ---- added 2026-11-07: verified through the gate (feeds parse, robots allow; news sitemaps found via robots.txt)
  S('tribune', 'The Tribune', 'www.tribuneindia.com', 'The Tribune Trust', 'National (Chandigarh)', 'en', [], { category: 'major', sitemap: true }),
  S('nie', 'The New Indian Express', 'www.newindianexpress.com', 'Express Publications (Madurai)', 'National (Chennai)', 'en', ['https://www.newindianexpress.com/states/rssfeed/?id=172&getXmlFeed=true'], { category: 'major', sitemap: true }),
  S('dh', 'Deccan Herald', 'www.deccanherald.com', 'The Printers (Mysore)', 'National (Bengaluru)', 'en', [], { category: 'major', sitemap: true }),
  S('fe', 'Financial Express', 'www.financialexpress.com', 'Indian Express Group', 'National (Mumbai)', 'en', [], { category: 'major', sitemap: true }),
  S('bl', 'BusinessLine', 'www.thehindubusinessline.com', 'THG Publishing', 'National (Chennai)', 'en', ['https://www.thehindubusinessline.com/feeder/default.rss', 'https://www.thehindubusinessline.com/news/feeder/default.rss'], { category: 'major', sitemap: true }),
  S('aajtak', 'Aaj Tak', 'www.aajtak.in', 'Living Media India', 'National (Hindi)', 'hi', ['https://www.aajtak.in/rssfeeds/?id=home'], { category: 'tv', sitemap: true }),
  S('abplive', 'ABP Live', 'news.abplive.com', 'ABP Group', 'National', 'en', ['https://news.abplive.com/news/india/feed', 'https://news.abplive.com/home/feed'], { category: 'tv', sitemap: true }),
  S('republic', 'Republic World', 'www.republicworld.com', 'ARG Outlier Media', 'National', 'en', ['https://www.republicworld.com/rss/latest-news.xml'], { category: 'tv', sitemap: true }),
  S('timesnow', 'Times Now', 'www.timesnownews.com', 'Times Network', 'National', 'en', ['https://www.timesnownews.com/feeds/gns-en-latest.xml'], { category: 'tv', sitemap: true }),
  S('wion', 'WION', 'www.wionews.com', 'Zee Media', 'Global (Delhi)', 'en', [], { category: 'tv', sitemap: true }),
  S('indiatv', 'India TV', 'www.indiatvnews.com', 'Independent News Service', 'National', 'en', ['https://www.indiatvnews.com/rssnews/topstory.xml', 'https://www.indiatvnews.com/rssnews/topstory-india.xml'], { category: 'tv', sitemap: true }),
  S('tv9hindi', 'TV9 Bharatvarsh', 'www.tv9hindi.com', 'Associated Broadcasting Company', 'National (Hindi)', 'hi', ['https://www.tv9hindi.com/feed'], { category: 'tv', sitemap: true }),
  S('ndtvindia', 'NDTV India', 'ndtv.in', 'AMG Media Networks', 'National (Hindi)', 'hi', ['https://feeds.feedburner.com/ndtvkhabar-latest'], { category: 'tv', sitemap: false }),
  S('cnbctv18', 'CNBC-TV18', 'www.cnbctv18.com', 'Network18', 'National (Mumbai)', 'en', ['https://www.cnbctv18.com/commonfeeds/v1/cne/rss/latest.xml'], { category: 'tv', sitemap: true }),
  S('mirrornow', 'Mirror Now', 'www.timesnownews.com', 'Times Network', 'National', 'en', [], { category: 'tv', sitemap: true }),
  S('asianetnews', 'Asianet News', 'www.asianetnews.com', 'Asianet News Media', 'Kerala, Karnataka', 'ml', ['https://www.asianetnews.com/rss'], { category: 'tv', sitemap: true }),
  S('tv9kannada', 'TV9 Kannada', 'tv9kannada.com', 'Associated Broadcasting Company', 'Karnataka', 'kn', [], { category: 'tv', sitemap: true }),
  S('tv9telugu', 'TV9 Telugu', 'tv9telugu.com', 'Associated Broadcasting Company', 'Andhra Pradesh, Telangana', 'te', [], { category: 'tv', sitemap: true }),
  S('tv9marathi', 'TV9 Marathi', 'www.tv9marathi.com', 'Associated Broadcasting Company', 'Maharashtra', 'mr', ['https://www.tv9marathi.com/feed'], { category: 'tv', sitemap: true }),
  S('tv9bangla', 'TV9 Bangla', 'tv9bangla.com', 'Associated Broadcasting Company', 'West Bengal', 'bn', [], { category: 'tv', sitemap: true }),
  S('ntvtelugu', 'NTV Telugu', 'ntvtelugu.com', 'Rachana Television', 'Andhra Pradesh, Telangana', 'te', ['https://ntvtelugu.com/feed'], { category: 'tv', sitemap: true }),
  S('puthiyathalaimurai', 'Puthiya Thalaimurai', 'www.puthiyathalaimurai.com', 'New Generation Media', 'Tamil Nadu', 'ta', [], { category: 'tv', sitemap: true }),
  S('thanthitv', 'Thanthi TV', 'www.thanthitv.com', 'Thanthi group', 'Tamil Nadu', 'ta', [], { category: 'tv', sitemap: true }),
  S('polimer', 'Polimer News', 'www.polimernews.com', 'Polimer Media', 'Tamil Nadu', 'ta', ['https://www.polimernews.com/rss'], { category: 'tv', sitemap: true }),
  S('mathrubhuminews', 'Mathrubhumi News', 'english.mathrubhumi.com', 'Mathrubhumi', 'Kerala', 'en', ['https://english.mathrubhumi.com/sitemaps/mathrubhumien/rss'], { category: 'tv', sitemap: true }),
  S('abpananda', 'ABP Ananda', 'bengali.abplive.com', 'ABP Group', 'West Bengal', 'bn', ['https://bengali.abplive.com/home/feed'], { category: 'tv', sitemap: true }),
  S('abpmajha', 'ABP Majha', 'marathi.abplive.com', 'ABP Group', 'Maharashtra', 'mr', ['https://marathi.abplive.com/home/feed'], { category: 'tv', sitemap: true }),
  S('pioneer', 'The Pioneer', 'www.dailypioneer.com', 'CMYK Printech', 'Delhi, Lucknow', 'en', [], { category: 'smaller', sitemap: true }),
  S('fpj', 'Free Press Journal', 'www.freepressjournal.in', 'Free Press Journal group', 'Mumbai, Indore', 'en', ['https://www.freepressjournal.in/stories.rss'], { category: 'smaller', sitemap: true }),
  S('asianage', 'The Asian Age', 'www.asianage.com', 'Deccan Chronicle Holdings', 'Delhi, Mumbai', 'en', ['https://www.asianage.com/google_feeds.xml'], { category: 'smaller', sitemap: false }),
  S('sentinel', 'The Sentinel (Assam)', 'www.sentinelassam.com', 'Sentinel group', 'Assam', 'en', [], { category: 'smaller', sitemap: true }),
  S('navhind', 'The Navhind Times', 'www.navhindtimes.in', 'Navhind Papers', 'Goa', 'en', ['https://navhindtimes.in/feed/'], { category: 'smaller', sitemap: false }),
  S('greaterkashmir', 'Greater Kashmir', 'www.greaterkashmir.com', 'GK Communications', 'Jammu and Kashmir', 'en', ['https://www.greaterkashmir.com/rss'], { category: 'smaller', sitemap: true }),
  S('excelsior', 'Daily Excelsior', 'www.dailyexcelsior.com', 'Excelsior group', 'Jammu and Kashmir', 'en', [], { category: 'smaller', sitemap: true }),
  S('shillongtimes', 'The Shillong Times', 'theshillongtimes.com', 'Shillong Times', 'Meghalaya', 'en', ['https://theshillongtimes.com/feed/'], { category: 'smaller', sitemap: false }),
  S('arunachaltimes', 'The Arunachal Times', 'arunachaltimes.in', 'Arunachal Times', 'Arunachal Pradesh', 'en', ['https://arunachaltimes.in/index.php/feed/'], { category: 'smaller', sitemap: false }),
  S('nagalandpost', 'Nagaland Post', 'nagalandpost.com', 'Nagaland Post', 'Nagaland', 'en', ['https://nagalandpost.com/feed/'], { category: 'smaller', sitemap: false }),
  S('ifp', 'Imphal Free Press', 'www.ifp.co.in', 'Imphal Free Press', 'Manipur', 'en', ['https://www.ifp.co.in/feed/'], { category: 'smaller', sitemap: false }),
  S('orissapost', 'Orissa POST', 'www.orissapost.com', 'Sambad group', 'Odisha', 'en', ['https://www.orissapost.com/feed/'], { category: 'smaller', sitemap: false }),
  S('starofmysore', 'Star of Mysore', 'starofmysore.com', 'Star of Mysore', 'Mysuru', 'en', ['https://starofmysore.com/feed/'], { category: 'smaller', sitemap: false }),
  S('heraldgoa', 'Herald Goa', 'www.heraldgoa.in', 'Herald Publications', 'Goa', 'en', ['https://www.heraldgoa.in/feed/'], { category: 'smaller', sitemap: false }),
  S('bhaskar', 'Dainik Bhaskar', 'www.bhaskar.com', 'DB Corp', 'Hindi belt', 'hi', ['https://www.bhaskar.com/rss-v1--category-1061.xml'], { category: 'regional', sitemap: true }),
  S('jagran', 'Dainik Jagran', 'www.jagran.com', 'Jagran Prakashan', 'Hindi belt', 'hi', [], { category: 'regional', sitemap: true }),
  S('amarujala', 'Amar Ujala', 'www.amarujala.com', 'Amar Ujala Ltd', 'Hindi belt', 'hi', ['https://www.amarujala.com/rss/india-news.xml'], { category: 'regional', sitemap: false }),
  S('livehindustan', 'Hindustan', 'www.livehindustan.com', 'HT Media', 'Hindi belt', 'hi', [], { category: 'regional', sitemap: true }),
  S('nbt', 'Navbharat Times', 'navbharattimes.indiatimes.com', 'Bennett, Coleman & Co.', 'Hindi belt', 'hi', ['https://navbharattimes.indiatimes.com/langapi/sitemap/gstandrssfeed.xml', 'https://navbharattimes.indiatimes.com/sitemap/rssfeed.xml'], { category: 'regional', sitemap: true }),
  S('patrika', 'Rajasthan Patrika', 'www.patrika.com', 'Patrika group', 'Rajasthan, Madhya Pradesh', 'hi', [], { category: 'regional', sitemap: true }),
  S('lokmat', 'Lokmat', 'www.lokmat.com', 'Lokmat Media', 'Maharashtra', 'mr', ['https://www.lokmat.com/rss/maharashtra.xml'], { category: 'regional', sitemap: false }),
  S('loksatta', 'Loksatta', 'www.loksatta.com', 'Indian Express Group', 'Maharashtra', 'mr', [], { category: 'regional', sitemap: true }),
  S('mtimes', 'Maharashtra Times', 'maharashtratimes.com', 'Bennett, Coleman & Co.', 'Maharashtra', 'mr', ['https://maharashtratimes.com/langapi/sitemap/gstandrssfeed.xml', 'https://maharashtratimes.com/sitemap/rssfeed.xml'], { category: 'regional', sitemap: false }),
  S('eisamay', 'Ei Samay', 'eisamay.com', 'Bennett, Coleman & Co.', 'West Bengal', 'bn', [], { category: 'regional', sitemap: true }),
  S('eenadu', 'Eenadu', 'www.eenadu.net', 'Ramoji group', 'Andhra Pradesh, Telangana', 'te', [], { category: 'regional', sitemap: true }),
  S('andhrajyothy', 'Andhra Jyothy', 'www.andhrajyothy.com', 'Aamoda Publications', 'Andhra Pradesh, Telangana', 'te', [], { category: 'regional', sitemap: true }),
  S('dinamani', 'Dinamani', 'www.dinamani.com', 'Express Publications (Madurai)', 'Tamil Nadu', 'ta', ['https://www.dinamani.com/stories.rss'], { category: 'regional', sitemap: true }),
  S('dailythanthi', 'Daily Thanthi', 'www.dailythanthi.com', 'Thanthi group', 'Tamil Nadu', 'ta', [], { category: 'regional', sitemap: true }),
  S('vikatan', 'Vikatan', 'www.vikatan.com', 'Vikatan group', 'Tamil Nadu', 'ta', [], { category: 'regional', sitemap: true }),
  S('mathrubhumi', 'Mathrubhumi', 'www.mathrubhumi.com', 'Mathrubhumi', 'Kerala', 'ml', ['https://www.mathrubhumi.com/sitemaps/mathrubhumi/rss'], { category: 'regional', sitemap: true }),
  S('keralakaumudi', 'Kerala Kaumudi', 'keralakaumudi.com', 'Kaumudi group', 'Kerala', 'ml', ['https://keralakaumudi.com/rss/topstories', 'https://keralakaumudi.com/rss/topstories'], { category: 'regional', sitemap: true }),
  S('prajavani', 'Prajavani', 'www.prajavani.net', 'The Printers (Mysore)', 'Karnataka', 'kn', [], { category: 'regional', sitemap: true }),
  S('vijaykarnataka', 'Vijay Karnataka', 'vijaykarnataka.com', 'Bennett, Coleman & Co.', 'Karnataka', 'kn', ['https://vijaykarnataka.com/langapi/sitemap/gstandrssfeed.xml', 'https://vijaykarnataka.com/sitemap/rssfeed.xml'], { category: 'regional', sitemap: false }),
  S('divyabhaskar', 'Divya Bhaskar', 'www.divyabhaskar.co.in', 'DB Corp', 'Gujarat', 'gu', [], { category: 'regional', sitemap: true }),
  S('sambad', 'Sambad', 'sambad.in', 'Sambad group', 'Odisha', 'or', ['https://sambad.in/rss'], { category: 'regional', sitemap: true }),
  S('pratidin', 'Asomiya Pratidin', 'www.asomiyapratidin.in', 'Pratidin group', 'Assam', 'as', ['https://www.asomiyapratidin.in/rss'], { category: 'regional', sitemap: true }),
  S('punjabkesari', 'Punjab Kesari', 'www.punjabkesari.in', 'Punjab Kesari group', 'Punjab, Delhi', 'hi', [], { category: 'regional', sitemap: true }),
  S('samayamtamil', 'Samayam Tamil', 'tamil.samayam.com', 'Bennett, Coleman & Co.', 'Tamil Nadu', 'ta', ['https://tamil.samayam.com/langapi/sitemap/gstandrssfeed.xml', 'https://tamil.samayam.com/sitemap/rssfeed.xml'], { category: 'regional_portal', sitemap: false }),
  S('samayamtelugu', 'Samayam Telugu', 'telugu.samayam.com', 'Bennett, Coleman & Co.', 'Andhra Pradesh, Telangana', 'te', ['https://telugu.samayam.com/langapi/sitemap/gstandrssfeed.xml', 'https://telugu.samayam.com/sitemap/rssfeed.xml'], { category: 'regional_portal', sitemap: false }),
  S('samayammalayalam', 'Samayam Malayalam', 'malayalam.samayam.com', 'Bennett, Coleman & Co.', 'Kerala', 'ml', ['https://malayalam.samayam.com/langapi/sitemap/gstandrssfeed.xml', 'https://malayalam.samayam.com/sitemap/rssfeed.xml'], { category: 'regional_portal', sitemap: false }),
  S('ietamil', 'Indian Express Tamil', 'tamil.indianexpress.com', 'Indian Express Group', 'Tamil Nadu', 'ta', ['https://tamil.indianexpress.com/rss'], { category: 'regional_portal', sitemap: false }),
  S('iemalayalam', 'Indian Express Malayalam', 'malayalam.indianexpress.com', 'Indian Express Group', 'Kerala', 'ml', ['https://malayalam.indianexpress.com/rss'], { category: 'regional_portal', sitemap: false }),
  S('iebangla', 'Indian Express Bangla', 'bengali.indianexpress.com', 'Indian Express Group', 'West Bengal', 'bn', ['https://bengali.indianexpress.com/rss'], { category: 'regional_portal', sitemap: false }),
  S('southfirst', 'South First', 'thesouthfirst.com', 'South First', 'South India', 'en', ['https://thesouthfirst.com/feed/'], { category: 'regional_portal', sitemap: true }),
  S('siasat', 'Siasat', 'www.siasat.com', 'Siasat Daily', 'Telangana', 'en', ['https://www.siasat.com/feed/'], { category: 'regional_portal', sitemap: true }),
  S('lallantop', 'The Lallantop', 'www.thelallantop.com', 'Living Media India', 'Hindi belt', 'hi', [], { category: 'regional_portal', sitemap: true }),
  S('kashmirobserver', 'Kashmir Observer', 'kashmirobserver.net', 'Kashmir Observer', 'Jammu and Kashmir', 'en', ['https://kashmirobserver.net/comments/feed/'], { category: 'regional_portal', sitemap: false }),
  S('eastmojo', 'EastMojo', 'www.eastmojo.com', 'EastMojo', 'North-east India', 'en', ['https://eastmojo.com/feed/', 'https://eastmojo.com/web-stories/feed/'], { category: 'regional_portal', sitemap: false }),
  S('odishatv', 'OdishaTV', 'odishatv.in', 'OTV', 'Odisha', 'en', ['https://odishatv.in/rss'], { category: 'regional_portal', sitemap: true }),
  S('punemirror', 'Pune Mirror', 'punemirror.com', 'Pune Mirror', 'Pune', 'en', ['https://punemirror.com/feed/'], { category: 'city', sitemap: true }),
  S('midday', 'Mid-day', 'www.mid-day.com', 'Jagran Prakashan', 'Mumbai', 'en', ['https://www.mid-day.com/Resources/midday/rss/mumbai-news.xml'], { category: 'city', sitemap: false }),
  S('dtnext', 'DT Next', 'www.dtnext.in', 'Thanthi group', 'Chennai', 'en', [], { category: 'city', sitemap: true }),
  S('citizenmatters', 'Citizen Matters', 'citizenmatters.in', 'Oorvani Foundation', 'Bengaluru, Chennai, Mumbai', 'en', ['https://citizenmatters.in/feed/'], { category: 'city', sitemap: false }),
  S('hydnews', 'Hyderabad (The Hindu city)', 'www.thehindu.com', 'THG Publishing', 'Hyderabad', 'en', ['https://www.thehindu.com/feeder/default.rss'], { category: 'city', sitemap: false }),
  S('hinducities', 'The Hindu city pages', 'www.thehindu.com', 'THG Publishing', 'Metros', 'en', ['https://www.thehindu.com/news/cities/bangalore/feeder/default.rss', 'https://www.thehindu.com/news/cities/Delhi/feeder/default.rss', 'https://www.thehindu.com/news/cities/mumbai/feeder/default.rss', 'https://www.thehindu.com/news/cities/kolkata/feeder/default.rss', 'https://www.thehindu.com/news/cities/Kochi/feeder/default.rss', 'https://www.thehindu.com/news/cities/Coimbatore/feeder/default.rss', 'https://www.thehindu.com/news/cities/Madurai/feeder/default.rss', 'https://www.thehindu.com/news/cities/Thiruvananthapuram/feeder/default.rss', 'https://www.thehindu.com/news/cities/Visakhapatnam/feeder/default.rss', 'https://www.thehindu.com/news/cities/Vijayawada/feeder/default.rss', 'https://www.thehindu.com/news/cities/Mangalore/feeder/default.rss', 'https://www.thehindu.com/news/cities/Tiruchirapalli/feeder/default.rss', 'https://www.thehindu.com/news/cities/puducherry/feeder/default.rss'], { category: 'city', sitemap: false }),
  S('htcities', 'Hindustan Times city pages', 'www.hindustantimes.com', 'HT Media', 'Metros', 'en', ['https://www.hindustantimes.com/feeds/rss/cities/mumbai-news/rssfeed.xml', 'https://www.hindustantimes.com/feeds/rss/cities/bengaluru-news/rssfeed.xml', 'https://www.hindustantimes.com/feeds/rss/cities/lucknow-news/rssfeed.xml', 'https://www.hindustantimes.com/feeds/rss/cities/kolkata-news/rssfeed.xml', 'https://www.hindustantimes.com/feeds/rss/cities/pune-news/rssfeed.xml', 'https://www.hindustantimes.com/feeds/rss/cities/chandigarh-news/rssfeed.xml', 'https://www.hindustantimes.com/feeds/rss/cities/gurugram-news/rssfeed.xml', 'https://www.hindustantimes.com/feeds/rss/cities/noida-news/rssfeed.xml', 'https://www.hindustantimes.com/feeds/rss/cities/patna-news/rssfeed.xml'], { category: 'city', sitemap: false }),
  S('iecities', 'Indian Express city pages', 'indianexpress.com', 'Indian Express Group', 'Metros', 'en', ['https://indianexpress.com/section/cities/mumbai/feed/', 'https://indianexpress.com/section/cities/bangalore/feed/', 'https://indianexpress.com/section/cities/pune/feed/', 'https://indianexpress.com/section/cities/chennai/feed/', 'https://indianexpress.com/section/cities/hyderabad/feed/', 'https://indianexpress.com/section/cities/kolkata/feed/', 'https://indianexpress.com/section/cities/lucknow/feed/', 'https://indianexpress.com/section/cities/ahmedabad/feed/', 'https://indianexpress.com/section/cities/chandigarh/feed/'], { category: 'city', sitemap: false }),
  S('toicities', 'Times of India city pages', 'timesofindia.indiatimes.com', 'Bennett, Coleman & Co.', 'Metros', 'en', ['https://timesofindia.indiatimes.com/rssfeeds/-2128838597.cms', 'https://timesofindia.indiatimes.com/rssfeeds/-2128833038.cms', 'https://timesofindia.indiatimes.com/rssfeeds/2950623.cms', 'https://timesofindia.indiatimes.com/rssfeeds/-2128816011.cms', 'https://timesofindia.indiatimes.com/rssfeeds/-2128830821.cms', 'https://timesofindia.indiatimes.com/rssfeeds/-2128821991.cms', 'https://timesofindia.indiatimes.com/rssfeeds/-2128819658.cms', 'https://timesofindia.indiatimes.com/rssfeeds/-2128821153.cms', 'https://timesofindia.indiatimes.com/rssfeeds/3942663.cms'], { category: 'city', sitemap: false }),
  S('rediff', 'Rediff', 'www.rediff.com', 'Rediff.com India', 'National', 'en', ['https://www.rediff.com/rss/newsrss.xml'], { category: 'portal', sitemap: true }),
  S('outlook', 'Outlook', 'www.outlookindia.com', 'Outlook Publishing', 'National', 'en', [], { category: 'portal', sitemap: true }),
  S('businesstoday', 'Business Today', 'www.businesstoday.in', 'Living Media India', 'National', 'en', ['https://www.businesstoday.in/rssfeeds/?id=home'], { category: 'portal', sitemap: true }),
  S('indiacom', 'India.com', 'www.india.com', 'Zee Media', 'National', 'en', ['https://www.india.com/feed/'], { category: 'portal', sitemap: true }),
  S('newsnation', 'News Nation', 'www.newsnationtv.com', 'News Nation Network', 'National (Hindi)', 'hi', ['https://www.newsnationtv.com/rss'], { category: 'portal', sitemap: true }),
  S('newslaundry', 'Newslaundry', 'www.newslaundry.com', 'Newslaundry Media', 'National (digital)', 'en', ['https://www.newslaundry.com/stories.rss'], { category: 'digital', sitemap: false }),
  S('tnm', 'The News Minute', 'www.thenewsminute.com', 'Spunklane Media', 'South India (digital)', 'en', ['https://www.thenewsminute.com/stories.rss'], { category: 'digital', sitemap: false }),
  S('opindia', 'OpIndia', 'www.opindia.com', 'Aadhyaasi Media', 'National (digital)', 'en', ['https://www.opindia.com/feed/'], { category: 'digital', sitemap: true }),
  S('altnews', 'Alt News', 'www.altnews.in', 'Pravda Media Foundation', 'National (fact-check)', 'en', ['https://www.altnews.in/feed/'], { category: 'digital', sitemap: false }),
  S('factly', 'Factly', 'factly.in', 'Factly Media', 'National (fact-check)', 'en', ['https://factly.in/comments/feed/', 'https://factly.in/home-blog-style/feed/'], { category: 'digital', sitemap: false }),
  S('thebetterindia', 'The Better India', 'thebetterindia.com', 'The Better India', 'National (digital)', 'en', ['https://thebetterindia.com/rss', 'https://thebetterindia.com/rss'], { category: 'digital', sitemap: false }),
  S('yourstory', 'YourStory', 'yourstory.com', 'YourStory Media', 'National (startups)', 'en', ['https://yourstory.com/feed'], { category: 'digital', sitemap: false }),
  S('inc42', 'Inc42', 'inc42.com', 'Inc42 Media', 'National (startups)', 'en', ['https://inc42.com/comments/feed/', 'https://inc42.com/web-stories/feed/'], { category: 'digital', sitemap: false }),
  S('mongabay', 'Mongabay India', 'india.mongabay.com', 'Mongabay', 'National (environment)', 'en', ['https://india.mongabay.com/feed/'], { category: 'digital', sitemap: false }),
  S('livelaw', 'LiveLaw', 'www.livelaw.in', 'LiveLaw Media', 'National (law)', 'en', ['https://www.livelaw.in/google_feeds.xml'], { category: 'digital', sitemap: true }),
  S('barandbench', 'Bar & Bench', 'www.barandbench.com', 'Bar & Bench', 'National (law)', 'en', ['https://www.barandbench.com/stories.rss'], { category: 'digital', sitemap: true }),
  S('frontline', 'Frontline', 'frontline.thehindu.com', 'THG Publishing', 'National (long-form)', 'en', ['https://frontline.thehindu.com/feeder/default.rss'], { category: 'digital', sitemap: true }),
  S('rbi', 'Reserve Bank of India', 'rbi.org.in', 'Reserve Bank of India', 'National (regulator)', 'en', ['https://www.rbi.org.in/pressreleases_rss.xml'], { category: 'official', sitemap: false }),
  S('sebi', 'SEBI', 'www.sebi.gov.in', 'Securities and Exchange Board of India', 'National (regulator)', 'en', ['https://www.sebi.gov.in/sebirss.xml'], { category: 'official', sitemap: false }),
  S('nyt', 'The New York Times', 'www.nytimes.com', 'The New York Times Company', 'Global (New York)', 'en', [], { category: 'global', sitemap: true, country: 'US' }),
  S('cnn', 'CNN', 'edition.cnn.com', 'Warner Bros. Discovery', 'Global (Atlanta)', 'en', [], { category: 'global', sitemap: true, country: 'US' }),
  S('scmp', 'South China Morning Post', 'www.scmp.com', 'Alibaba', 'Global (Hong Kong)', 'en', ['https://www.scmp.com/rss/91/feed'], { category: 'global', sitemap: false, country: 'HK' }),
  S('dailystar', 'The Daily Star', 'www.thedailystar.net', 'Mediaworld', 'Bangladesh', 'en', ['https://www.thedailystar.net/frontpage/rss.xml'], { category: 'global', sitemap: true, country: 'BD' }),
  S('gulfnews', 'Gulf News', 'gulfnews.com', 'Al Nisr Publishing', 'UAE', 'en', [], { category: 'global', sitemap: true, country: 'AE' }),
  S('khaleej', 'Khaleej Times', 'www.khaleejtimes.com', 'Galadari group', 'UAE', 'en', ['https://www.khaleejtimes.com/api/v1/collections/top-section.rss', 'https://www.khaleejtimes.com/api/v1/collections/uae.rss'], { category: 'global', sitemap: false, country: 'AE' }),
  S('abcau', 'ABC News (Australia)', 'www.abc.net.au', 'Australian Broadcasting Corporation', 'Australia', 'en', ['https://www.abc.net.au/news/feed/51120/rss.xml'], { category: 'global', sitemap: false, country: 'AU' }),
  // ---- PR wires and brand / marketing news (press releases, brand mentions, influencer and collab coverage)
  S('prnewswire_in', 'PR Newswire India', 'www.prnewswire.com', 'Cision', 'India (press releases)', 'en', ['https://www.prnewswire.com/rss/news-releases-list.rss'], { category: 'pr', sitemap: true }),
  S('pressreleasepoint', 'Business News This Week', 'businessnewsthisweek.com', 'BNTW', 'India (press releases)', 'en', ['https://businessnewsthisweek.com/feed/', 'https://businessnewsthisweek.com/comments/feed/'], { category: 'pr', sitemap: false }),
  S('afaqs', 'afaqs!', 'www.afaqs.com', 'afaqs', 'Marketing and brand news', 'en', ['https://www.afaqs.com/rss'], { category: 'trade', sitemap: true, sectors: ['media'] }),   // marketing and media trade journalism, not a press-release wire
  S('socialsamosa', 'Social Samosa', 'www.socialsamosa.com', 'Social Samosa', 'Social media and influencer marketing', 'en', ['https://www.socialsamosa.com/rss'], { category: 'pr', sitemap: true }),
  S('bestmediainfo', 'BestMediaInfo', 'bestmediainfo.com', 'BestMediaInfo', 'Marketing and brand news', 'en', ['https://bestmediainfo.com/rss'], { category: 'pr', sitemap: true }),
  // ---- Category and trade press: launches, reviews and owner stories that general news rarely carries for a
  // consumer brand. Each names its sectors; a story searches the ones its subject belongs to (sectorsOf).
  // Feeds checked 2026-11-09; Autocar India, CarToq, Team-BHP, 91mobiles, Koimoi and housing.com refused or had none.
  ...[
    ['rushlane', 'Rushlane', 'www.rushlane.com', 'Rushlane', ['https://www.rushlane.com/feed'], ['auto']],
    ['motorbeam', 'MotorBeam', 'www.motorbeam.com', 'MotorBeam', ['https://www.motorbeam.com/feed/'], ['auto']],
    ['gaadiwaadi', 'GaadiWaadi', 'www.gaadiwaadi.com', 'GaadiWaadi', ['https://www.gaadiwaadi.com/feed/'], ['auto']],
    ['etauto', 'ETAuto', 'auto.economictimes.indiatimes.com', 'Bennett, Coleman & Co.', ['https://auto.economictimes.indiatimes.com/rss/topstories'], ['auto']],
    ['evreporter', 'EVreporter', 'evreporter.com', 'EVreporter', ['https://evreporter.com/feed/'], ['auto']],
    ['gadgets360', 'Gadgets 360', 'www.gadgets360.com', 'Red Pixels Ventures', ['https://feeds.feedburner.com/gadgets360-latest'], ['tech']],
    ['beebom', 'Beebom', 'beebom.com', 'Beebom Media', ['https://beebom.com/feed/'], ['tech']],
    ['ettelecom', 'ETTelecom', 'telecom.economictimes.indiatimes.com', 'Bennett, Coleman & Co.', ['https://telecom.economictimes.indiatimes.com/rss/topstories'], ['tech']],
    ['etretail', 'ETRetail', 'retail.economictimes.indiatimes.com', 'Bennett, Coleman & Co.', ['https://retail.economictimes.indiatimes.com/rss/topstories'], ['retail', 'food', 'fashion']],
    ['ethospitality', 'ETHospitality', 'hospitality.economictimes.indiatimes.com', 'Bennett, Coleman & Co.', ['https://hospitality.economictimes.indiatimes.com/rss/topstories'], ['food', 'travel']],
    ['etbrandequity', 'ETBrandEquity', 'brandequity.economictimes.indiatimes.com', 'Bennett, Coleman & Co.', ['https://brandequity.economictimes.indiatimes.com/rss/topstories'], ['auto', 'tech', 'retail', 'food', 'fashion', 'finance', 'realty', 'entertainment', 'health', 'travel']],
    ['etrealty', 'ETRealty', 'realty.economictimes.indiatimes.com', 'Bennett, Coleman & Co.', ['https://realty.economictimes.indiatimes.com/rss/topstories'], ['realty']],
    ['etbfsi', 'ETBFSI', 'bfsi.economictimes.indiatimes.com', 'Bennett, Coleman & Co.', ['https://bfsi.economictimes.indiatimes.com/rss/topstories'], ['finance']],
    ['ethealth', 'ETHealthworld', 'health.economictimes.indiatimes.com', 'Bennett, Coleman & Co.', ['https://health.economictimes.indiatimes.com/rss/topstories'], ['health']],
    ['voguein', 'Vogue India', 'www.vogue.in', 'Condé Nast India', ['https://www.vogue.in/feed/rss'], ['fashion']],
    ['fashionunited', 'FashionUnited India', 'fashionunited.in', 'FashionUnited', ['https://fashionunited.in/rss-news'], ['fashion', 'retail']],
    ['fnbnews', 'FnB News', 'www.fnbnews.com', 'Saffron Media', ['https://www.fnbnews.com/rss'], ['food']],
    ['medianews4u', 'MediaNews4U', 'www.medianews4u.com', 'MediaNews4U', ['https://www.medianews4u.com/feed/'], ['media']],
    ['brandequity', 'ET BrandEquity', 'brandequity.economictimes.indiatimes.com', 'Bennett, Coleman & Co.', ['https://brandequity.economictimes.indiatimes.com/rss/topstories'], ['media', 'retail', 'food', 'fashion']],
    ['bollywoodhungama', 'Bollywood Hungama', 'www.bollywoodhungama.com', 'Hungama Digital', ['https://www.bollywoodhungama.com/rss/news.xml'], ['entertainment']],
  ].map(([id, name, host, owner, feeds, sectors]) => S(id, name, host, owner, 'Category and trade press', 'en', feeds, { category: 'trade', sitemap: false, sectors })),
];

// A subject's sectors, from its name, keywords and background: which trade press to search.
const SECTOR_RE = {
  auto: /\b(bikes?|motorcycles?|motorbikes?|scooters?|cars?|suvs?|sedans?|hatchbacks?|e-?v|electric vehicles?|vehicles?|automobiles?|automotive|two-?wheelers?|four-?wheelers?|tractors?|trucks?|bobber|cruiser|royal enfield|yezdi|jawa|hero|bajaj|tvs|maruti|tata motors|mahindra|ola electric|ather)\b/i,
  tech: /\b(phones?|smartphones?|mobiles?|laptops?|gadgets?|apps?|software|saas|telecom|5g|earbuds|wearables?|smartwatch(es)?|electronics)\b/i,
  retail: /\b(retail(er)?s?|stores?|e-?commerce|d2c|supermarkets?|quick commerce)\b/i,
  food: /\b(food|foods|dairy|milk|ghee|snacks?|beverages?|drinks?|restaurants?|cafes?|qsr|fmcg|biscuits?|tea|coffee|spices?)\b/i,
  fashion: /\b(fashion|apparel|clothing|jewell?ery|beauty|cosmetics|skincare|footwear|sarees?)\b/i,
  finance: /\b(banks?|banking|insurance|loans?|nbfc|fintech|mutual funds?|credit cards?|payments?)\b/i,
  realty: /\b(real estate|realty|apartments?|villas?|housing|property|properties|builders?|developers?)\b/i,
  entertainment: /\b(films?|movies?|cinema|actors?|actress|ott|series|music|albums?|box office|tollywood|kollywood|bollywood)\b/i,
  health: /\b(hospitals?|clinics?|pharma|medicines?|healthcare|diagnostics?|wellness)\b/i,
  travel: /\b(hotels?|resorts?|airlines?|travel|tourism)\b/i,
  media: /\b(news ?channels?|broadcast(er|ers|ing)?|television|tv (news|channels?)|news (media|portal|network)|newspapers?|media (house|group|company|network)|publishers?|publishing|radio|digital media|advertising|ad agenc(y|ies))\b/i,
};
export const sectorsOf = (text) => Object.keys(SECTOR_RE).filter((k) => SECTOR_RE[k].test(String(text || '')));
export const tradeHosts = (sectors) => REGISTER.filter((s) => s.category === 'trade' && s.sectors.some((x) => sectors.includes(x))).map((s) => s.host.replace(/^www\./, ''));

// Categories for the original entries; every other source names its own.
const FIRST = {'thehindu': 'major', 'indianexpress': 'major', 'ndtv': 'tv', 'ndtvprofit': 'tv', 'toi': 'major', 'et': 'major', 'ht': 'major', 'mint': 'major', 'indiatoday': 'tv', 'scroll': 'digital', 'thewire': 'digital', 'theprint': 'digital', 'thequint': 'digital', 'dte': 'digital', 'onmanorama': 'regional_portal', 'telanganatoday': 'smaller'};
const FIRST_SITEMAPS = new Set(['indianexpress.com', 'www.thehindu.com', 'economictimes.indiatimes.com', 'timesofindia.indiatimes.com', 'www.indiatoday.in', 'www.hindustantimes.com', 'scroll.in', 'theprint.in', 'www.downtoearth.org.in', 'www.onmanorama.com', 'telanganatoday.com', 'www.theguardian.com', 'www.aljazeera.com']);
for (const s of REGISTER) { s.category ||= FIRST[s.id] || 'global'; s.sitemap ??= FIRST_SITEMAPS.has(s.host) && s.category !== 'global' || ['www.theguardian.com', 'www.aljazeera.com'].includes(s.host); }

// Crawl categories (the share of a story's crawl each gets is in Settings).
export const CATEGORIES = [
  { id: 'major', name: 'Major newspapers', share: 0.16 },
  { id: 'tv', name: 'National and regional TV (web and apps)', share: 0.14 },
  { id: 'regional', name: 'Regional-language publications', share: 0.13 },
  { id: 'regional_portal', name: 'Regional portals', share: 0.08 },
  { id: 'smaller', name: 'Smaller newspapers', share: 0.08 },
  { id: 'city', name: 'City pages', share: 0.08 },
  { id: 'portal', name: 'Online news portals', share: 0.07 },
  { id: 'digital', name: 'Online content publishers', share: 0.10 },
  { id: 'official', name: 'Official and primary sources', share: 0.06 },
  { id: 'pr', name: 'Press releases and brand news', share: 0.05 },
  { id: 'trade', name: 'Category and trade press', share: 0.06 },
  { id: 'global', name: 'International coverage', share: 0.04 },
  { id: 'other', name: 'Discovered elsewhere', share: 0.06 },
];
// Sources that refused the honest crawler (robots.txt, or blocking non-browser clients) when checked on 2026-11-07.
// They are reached only through licensing or an allow-list, never by disguise.
export const REFUSED = [{'name': 'Business Standard', 'category': 'major'}, {'name': 'The Telegraph', 'category': 'major'}, {'name': 'Deccan Chronicle', 'category': 'major'}, {'name': 'The Statesman', 'category': 'smaller'}, {'name': 'The Assam Tribune', 'category': 'smaller'}, {'name': 'The Hitavada', 'category': 'smaller'}, {'name': 'Zee News', 'category': 'tv'}, {'name': 'Zee News Hindi', 'category': 'tv'}, {'name': 'News18', 'category': 'tv'}, {'name': 'DD News', 'category': 'tv'}, {'name': 'Zee 24 Taas', 'category': 'tv'}, {'name': 'News18 Tamil Nadu', 'category': 'tv'}, {'name': 'News18 Kannada', 'category': 'tv'}, {'name': 'Anandabazar Patrika', 'category': 'regional'}, {'name': 'Sakshi', 'category': 'regional'}, {'name': 'Dinamalar', 'category': 'regional'}, {'name': 'Malayala Manorama', 'category': 'regional'}, {'name': 'Udayavani', 'category': 'regional'}, {'name': 'Gujarat Samachar', 'category': 'regional'}, {'name': 'Ajit', 'category': 'regional'}, {'name': 'Oneindia Tamil', 'category': 'regional_portal'}, {'name': 'Oneindia Kannada', 'category': 'regional_portal'}, {'name': 'Oneindia Telugu', 'category': 'regional_portal'}, {'name': 'Oneindia Malayalam', 'category': 'regional_portal'}, {'name': 'HT Bangla', 'category': 'regional_portal'}, {'name': 'HT Tamil', 'category': 'regional_portal'}, {'name': 'Bangalore Mirror', 'category': 'city'}, {'name': 'Firstpost', 'category': 'portal'}, {'name': 'Moneycontrol', 'category': 'portal'}, {'name': 'Oneindia', 'category': 'portal'}, {'name': 'The Federal', 'category': 'portal'}, {'name': 'Swarajya', 'category': 'digital'}, {'name': 'Article 14', 'category': 'digital'}, {'name': 'IndiaSpend', 'category': 'digital'}, {'name': 'BOOM', 'category': 'digital'}, {'name': 'The Caravan', 'category': 'digital'}, {'name': 'Press Information Bureau', 'category': 'official'}, {'name': 'Ministry of External Affairs', 'category': 'official'}, {'name': 'Dawn', 'category': 'global'}];

// Wire services: copy credited to these is one origin however many outlets carry it.
export const WIRES = [
  { id: 'pti', name: 'PTI', re: /\b(PTI|Press Trust of India)\b/ },
  { id: 'ani', name: 'ANI', re: /\b(ANI|Asian News International)\b/ },
  { id: 'ians', name: 'IANS', re: /\bIANS\b/ },
  { id: 'uni', name: 'UNI', re: /\b(UNI|United News of India)\b/ },
  { id: 'reuters', name: 'Reuters', re: /\bReuters\b/ },
  { id: 'afp', name: 'AFP', re: /\b(AFP|Agence France-Presse)\b/ },
  { id: 'ap', name: 'AP', re: /\b(Associated Press|\(AP\))\b/ },
];

export function seedRegister() {
  const up = q(`INSERT INTO sources(id,name,host,kind,owner,lean,language,region,country,factuality,wire,licence,feeds)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name, host=excluded.host,
    owner=excluded.owner, language=excluded.language, region=excluded.region, country=excluded.country, feeds=excluded.feeds`);
  for (const s of REGISTER) up.run(s.id, s.name, s.host, s.kind, s.owner, s.lean, s.language, s.region, s.country, s.factuality, s.wire, s.licence, JSON.stringify(s.feeds));
}

const byHost = new Map();
// A document's crawl category: city sections count as city pages whatever the outlet.
export function categoryFor(doc) {
  if (/\/(cities|city|city-news)\/|-city-news|\/local-news\//i.test(doc.url || '')) return 'city';
  const src = (doc.source_id && REGISTER.find((s) => s.id === doc.source_id)) || sourceForHost(doc.host);
  if (src) return src.category;
  if (/\.gov\.in$|\.nic\.in$/.test(doc.host || '')) return 'official';
  return 'other';
}

export function sourceForHost(host) {
  if (!byHost.size) for (const s of REGISTER) if (!byHost.has(s.host)) byHost.set(s.host, s);
  host = (host || '').toLowerCase();
  return byHost.get(host) || byHost.get('www.' + host) || byHost.get(host.replace(/^www\./, '')) || null;
}

// Platform coverage register. `state` is derived at runtime from credentials and
// policy, so the meter cannot drift from what the collectors can actually do.
export const PLATFORMS = [
  { id: 'mastodon', name: 'Mastodon', share: 0.05, route: 'Open public API (mastodon.social search and hashtag timelines)', excludes: 'Other instances not federated to mastodon.social; followers-only posts', needs: null },
  { id: 'bluesky', name: 'Bluesky', share: 0.03, route: 'AT Protocol public API with an app password', excludes: 'Posts outside search results', needs: ['bluesky_handle', 'bluesky_app_password'] },
  { id: 'youtube', name: 'YouTube', share: 0.5, route: 'Official YouTube Data API v3 (API key or OAuth sign-in): search, video metadata, comments', excludes: 'Transcripts; comments disabled by the uploader', needs: ['youtube_api_key'] },
  { id: 'x', name: 'X', share: 0.2, route: 'Official X API, pay-per-use ($0.005 per post read), sampled within a fixed monthly budget', excludes: 'Protected accounts; posts beyond the monthly read cap', needs: ['x_bearer_token'], paid: true },
  { id: 'reddit', name: 'Reddit', share: 0.1, route: 'Reddit Data API under a commercial agreement', excludes: 'Private and quarantined communities', needs: ['reddit_client_id', 'reddit_client_secret'] },
  { id: 'telegram', name: 'Telegram public channels', share: 0.12, route: 'Official Telegram API, public channels only', excludes: 'Private groups and chats', needs: ['telegram_api_id', 'telegram_api_hash'], pendingNote: 'Collector needs an MTProto session; adapter not enabled in this build' },
  { id: 'facebook', name: 'Facebook public Pages', share: 0, route: 'Meta Page Public Content Access (App Review required)', excludes: 'Personal profiles, groups', needs: ['meta_ppca_token'], pendingNote: 'Pending Meta approval' },
  { id: 'instagram', name: 'Instagram', share: 0, route: 'Official Hashtag Search API (30 hashtags per 7 days) and authorised accounts', excludes: 'Stories, private accounts and untracked hashtags', needs: ['meta_ig_token'], partial: true, pendingNote: 'Pending Meta approval' },
  { id: 'google', name: 'Google (web results)', share: 0, route: 'Apify, apify/google-search-scraper (Google India results)', excludes: 'Pages Google does not index or rank in the first pages', needs: ['apify_only'] },
  { id: 'quora', name: 'Quora', share: 0, route: 'Apify, fatihtahta/quora-scraper (public search)', excludes: 'Private Spaces and content outside Quora search', needs: ['apify_only'] },
  { id: 'whatsapp', name: 'WhatsApp', share: 0, route: 'Opt-in tip line on the WhatsApp Business API; no access to private chats', excludes: 'All private chats', needs: ['whatsapp_tipline'], consented: true },
  { id: 'tiktok', name: 'TikTok', share: 0, route: 'None', excludes: 'Everything', excluded: 'not available in India' },
  { id: 'linkedin', name: 'LinkedIn', share: 0, route: 'None', excludes: 'Everything', excluded: 'LinkedIn prohibits automated collection' },
];
