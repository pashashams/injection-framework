/* Seed script: loads the SAME graph data the frontend uses
   (src/graph-seed-data.js) into Neo4j.

   - Idempotent: uses MERGE and clears prior :GraphNode data first, so it can be
     run repeatedly (`npm run seed`) without creating duplicates.
   - Preserves child order via the `order` property on each relationship.
   - Adds extra labels by node type (:Framework / :Injection / :Concept / :Investor).
   - Uses HAS_HEAD for framework→head, HAS_BRANCH for everything else. */

import dotenv from "dotenv";
import { v4 as uuid } from "uuid";
import { getSession, closeDriver } from "./neo4j.js";
import { DATA } from "../src/graph-seed-data.js";
import { DATA_FA } from "../src/graph-fa-data.js";

dotenv.config();

/* Pick the extra label for a node based on its type. */
function extraLabel(type) {
  switch (type) {
    case "center": return "Framework";
    case "head": return "Injection";
    case "investor": return "Investor";
    case "child":
    default: return "Concept";
  }
}

/* framework→head uses HAS_HEAD; all other parent→child uses HAS_BRANCH. */
function relTypeFor(parentId) {
  return parentId === "framework" ? "HAS_HEAD" : "HAS_BRANCH";
}

/* =========================================================================
   IRANIAN AI / DATA / ROBOTICS NETWORK  (additive, faithful multi-edge graph)

   This dataset lives entirely under its OWN label namespace (:AINode + a role
   label) so it is fully separate from the Injection-Framework graph (:GraphNode)
   that the frontend renders — the radial UI and graph engine are untouched.
   It is idempotent: every run first removes all :AINode nodes, then rebuilds.
   Edge types: BELONGS_TO (person/company→cluster), AFFILIATED_WITH (person→org),
   WORKS_ON (person/company→domain), OFFERS (company→product),
   LOCATED_IN (org→location), PART_OF (lab→parent org).
   ========================================================================= */
const AI_SOURCES = ["iranian_ai_network_pdf", "ai_people_info_report_pdf"];

const AI_LOCATIONS = [
  { id: "loc_iran", labelFa: "ایران", labelEn: "Iran" },
  { id: "loc_usa", labelFa: "ایالات متحده", labelEn: "United States" },
  { id: "loc_qatar", labelFa: "قطر", labelEn: "Qatar" },
  { id: "loc_uk", labelFa: "بریتانیا", labelEn: "United Kingdom" },
];

const AI_CLUSTERS = [
  { id: "cluster_iran_academia", labelFa: "هسته ایران - دانشگاه/آزمایشگاه", labelEn: "Iran University/Lab Core" },
  { id: "cluster_llm_open_ai", labelFa: "هسته LLM / AI باز", labelEn: "LLM / Open AI Core" },
  { id: "cluster_data_optimization", labelFa: "هسته داده و بهینه‌سازی", labelEn: "Data & Optimization Core" },
  { id: "cluster_robotics_hri", labelFa: "هسته روباتیک و تعامل انسان-هوش مصنوعی", labelEn: "Robotics & Human-AI Interaction Core" },
  { id: "cluster_product_industrial_ai", labelFa: "هسته محصول و AI صنعتی", labelEn: "Product & Industrial AI Core" },
  { id: "cluster_multimodal_social_ai", labelFa: "هسته چندوجهی / Social AI", labelEn: "Multimodal / Social AI Core" },
  { id: "cluster_vision_medical", labelFa: "هسته بینایی ماشین و پزشکی", labelEn: "Machine Vision & Medical Core" },
  { id: "cluster_persian_nlp_enterprise", labelFa: "هسته NLP فارسی و سازمانی", labelEn: "Persian & Enterprise NLP Core" },
  { id: "cluster_companies_products", labelFa: "هسته شرکت‌ها و محصولات AI ایرانی", labelEn: "Iranian AI Companies & Products Core" },
];

const AI_ORGS = [
  { id: "org_university_of_tehran", labelFa: "دانشگاه تهران", labelEn: "University of Tehran", location: "loc_iran" },
  { id: "org_sharif_university", labelFa: "دانشگاه صنعتی شریف", labelEn: "Sharif University of Technology", location: "loc_iran" },
  { id: "org_shahid_beheshti_university", labelFa: "دانشگاه شهید بهشتی", labelEn: "Shahid Beheshti University", location: "loc_iran" },
  { id: "org_khatam_university", labelFa: "دانشگاه خاتم", labelEn: "Khatam University", location: "loc_iran" },
  { id: "org_teias", labelFa: "TEIAS", labelEn: "Tehran Institute for Advanced Studies (TEIAS)", location: "loc_iran", partOf: "org_khatam_university" },
  { id: "org_ipm", labelFa: "IPM", labelEn: "Institute for Research in Fundamental Sciences (IPM)", location: "loc_iran" },
  { id: "org_cast", labelFa: "CAST", labelEn: "Center for Advanced Systems and Technologies (CAST)", location: "loc_iran", partOf: "org_university_of_tehran" },
  { id: "org_mll_sharif", labelFa: "آزمایشگاه یادگیری ماشین شریف (MLL)", labelEn: "Machine Learning Lab Sharif (MLL)", location: "loc_iran", partOf: "org_sharif_university" },
  { id: "org_dml_sharif", labelFa: "آزمایشگاه DML شریف", labelEn: "DML Sharif", location: "loc_iran", partOf: "org_sharif_university" },
  { id: "org_qcri", labelFa: "QCRI", labelEn: "Qatar Computing Research Institute (QCRI)", location: "loc_qatar" },
  { id: "org_uw", labelFa: "دانشگاه واشنگتن", labelEn: "University of Washington", location: "loc_usa" },
  { id: "org_ai2", labelFa: "Ai2", labelEn: "Allen Institute for AI (Ai2)", location: "loc_usa" },
  { id: "org_stanford", labelFa: "دانشگاه استنفورد", labelEn: "Stanford University", location: "loc_usa" },
  { id: "org_iliad", labelFa: "آزمایشگاه ILIAD", labelEn: "Stanford ILIAD Lab", location: "loc_usa", partOf: "org_stanford" },
  { id: "org_university_of_maryland", labelFa: "دانشگاه مریلند", labelEn: "University of Maryland", location: "loc_usa" },
  { id: "org_relai", labelFa: "آزمایشگاه RELAI", labelEn: "RELAI Lab (UMD)", location: "loc_usa", partOf: "org_university_of_maryland" },
  { id: "org_google_research", labelFa: "Google Research", labelEn: "Google Research", location: "loc_usa" },
  { id: "org_google_deepmind", labelFa: "Google DeepMind", labelEn: "Google DeepMind", location: "loc_uk" },
  { id: "org_upenn", labelFa: "دانشگاه پنسیلوانیا", labelEn: "University of Pennsylvania", location: "loc_usa" },
  { id: "org_cisco_foundation_ai", labelFa: "Cisco Foundation AI", labelEn: "Cisco Foundation AI", location: "loc_usa" },
  { id: "org_ucla", labelFa: "UCLA", labelEn: "University of California, Los Angeles (UCLA)", location: "loc_usa" },
  { id: "org_bigml", labelFa: "آزمایشگاه BigML", labelEn: "BigML Lab (UCLA)", location: "loc_usa", partOf: "org_ucla" },
  { id: "org_usc_ict", labelFa: "USC ICT", labelEn: "USC Institute for Creative Technologies", location: "loc_usa" },
  { id: "org_ihp_lab", labelFa: "آزمایشگاه IHP", labelEn: "IHP Lab (USC ICT)", location: "loc_usa", partOf: "org_usc_ict" },
  { id: "org_matroid", labelFa: "Matroid", labelEn: "Matroid", location: "loc_usa", type: "company" },
  { id: "org_elastixai", labelFa: "ElastixAI", labelEn: "ElastixAI", location: "loc_usa", type: "company" },
  { id: "org_microsoft_ai", labelFa: "Microsoft AI", labelEn: "Microsoft AI", location: "loc_usa", type: "company" },
];

/* Company node (also created as an Organization, with extra cluster/domain/product links). */
const AI_COMPANY = {
  id: "org_rade_ai", labelFa: "راده AI", labelEn: "Rade AI", location: "loc_iran", type: "company",
  description: "شرکت/تیم ایرانی فعال در راهکارهای هوش مصنوعی و داده، شامل دستیار هوشمند سازمانی مبتنی بر RAG، دیجیتال لیسنینگ، تحلیل شبکه‌های اجتماعی، BI و پردازش تصویر و ویدیو.",
  fields: ["Enterprise RAG", "Digital Listening", "Social Network Analysis", "NLP", "Big Data", "Business Intelligence", "Image and Video Processing"],
  clusters: ["cluster_companies_products", "cluster_persian_nlp_enterprise"],
  products: ["product_rade_enterprise_assistant", "product_rade_digital_listening", "product_rade_investment_advisor"],
};

const AI_PRODUCTS = [
  { id: "product_rade_enterprise_assistant", labelFa: "دستیار هوشمند سازمانی", labelEn: "Enterprise Smart Assistant" },
  { id: "product_rade_digital_listening", labelFa: "دیجیتال لیسنینگ", labelEn: "Digital Listening" },
  { id: "product_rade_investment_advisor", labelFa: "مشاور هوشمند سرمایه‌گذاری", labelEn: "Smart Investment Advisor" },
];

const AI_PEOPLE = [
  { id: "person_aghil_yousefi_koma", labelFa: "عقیل یوسفی‌کما", labelEn: "Aghil Yousefi-Koma", status: "داخل ایران",
    orgs: ["org_university_of_tehran", "org_cast"], clusters: ["cluster_robotics_hri", "cluster_iran_academia"],
    fields: ["Robotics", "Control", "Mechatronics", "Humanoid Robots", "Surena"],
    description: "استاد دانشگاه تهران و مدیر CAST؛ مرتبط با پروژه‌های روبات انسان‌نما Surena." },
  { id: "person_hadi_moradi", labelFa: "هادی مرادی", labelEn: "Hadi Moradi", status: "داخل ایران",
    orgs: ["org_university_of_tehran"], clusters: ["cluster_robotics_hri", "cluster_multimodal_social_ai", "cluster_iran_academia"],
    fields: ["Robotics", "Intelligent Systems", "Human-Robot Interaction", "Social Robotics", "Rehabilitation/Education Robotics"],
    description: "پژوهشگر روباتیک و سیستم‌های هوشمند با تمرکز بر تعامل انسان-روبات و کاربردهای درمانی/آموزشی." },
  { id: "person_mahdieh_soleymani", labelFa: "مهدیه سلیمانی", labelEn: "Mahdieh Soleymani", status: "داخل ایران",
    orgs: ["org_sharif_university", "org_mll_sharif"], clusters: ["cluster_llm_open_ai", "cluster_multimodal_social_ai", "cluster_iran_academia"],
    fields: ["Machine Learning", "Generative Models", "Reinforcement Learning", "Vision-Language Models"],
    description: "مدیر Machine Learning Lab شریف؛ فعال در یادگیری ماشین، مدل‌های مولد و مدل‌های vision-language." },
  { id: "person_behnam_bahrak", labelFa: "بهنام بحرک", labelEn: "Behnam Bahrak", status: "داخل ایران",
    orgs: ["org_teias", "org_khatam_university"], clusters: ["cluster_data_optimization", "cluster_iran_academia"],
    fields: ["Data Science", "Applied Machine Learning", "Network Science", "Decentralized Finance"],
    description: "عضو TEIAS و فعال در علم داده، یادگیری ماشین کاربردی و network science." },
  { id: "person_heshaam_faili", labelFa: "هشام فائلی", labelEn: "Heshaam Faili", status: "داخل ایران",
    orgs: ["org_university_of_tehran", "org_ipm"], clusters: ["cluster_persian_nlp_enterprise", "cluster_iran_academia"],
    fields: ["Persian NLP", "Information Retrieval", "Machine Translation", "Computational Linguistics"],
    description: "پژوهشگر NLP فارسی، بازیابی اطلاعات، ترجمه ماشینی و زبان‌شناسی محاسباتی." },
  { id: "person_ali_farhadi", labelFa: "علی فرهادی", labelEn: "Ali Farhadi", status: "خارج از ایران / پل بین‌المللی",
    orgs: ["org_microsoft_ai", "org_uw"], clusters: ["cluster_llm_open_ai", "cluster_product_industrial_ai"],
    fields: ["Computer Vision", "Open AI Models", "LLM", "Edge AI"],
    description: "پژوهشگر برجسته AI و computer vision با اتصال به اکوسیستم Microsoft AI و UW." },
  { id: "person_hannaneh_hajishirzi", labelFa: "حنانه حاجی‌شیرزی", labelEn: "Hannaneh Hajishirzi", status: "خارج از ایران / پل بین‌المللی",
    orgs: ["org_uw", "org_ai2"], clusters: ["cluster_llm_open_ai"],
    fields: ["NLP", "LLM", "Generative AI", "Reasoning", "Open Language Models"],
    description: "استاد UW و پژوهشگر ارشد Ai2؛ فعال در LLM، reasoning و open language models." },
  { id: "person_dorsa_sadigh", labelFa: "درسا صادقی", labelEn: "Dorsa Sadigh", status: "خارج از ایران / پل بین‌المللی",
    orgs: ["org_stanford", "org_iliad"], clusters: ["cluster_robotics_hri"],
    fields: ["Human-AI Interaction", "Robotics", "Autonomous Agents", "Safe Interaction"],
    description: "پژوهشگر Stanford در تعامل ایمن انسان و عامل‌های هوشمند، robot learning و HRI." },
  { id: "person_soheil_feizi", labelFa: "سهیل فیضی", labelEn: "Soheil Feizi", status: "خارج از ایران / پل بین‌المللی",
    orgs: ["org_university_of_maryland", "org_relai"], clusters: ["cluster_llm_open_ai", "cluster_data_optimization"],
    fields: ["AI Reliability", "Robustness", "Trustworthy ML", "Vision"],
    description: "فعال در reliable AI، robustness و ارزیابی اعتمادپذیری مدل‌های هوش مصنوعی." },
  { id: "person_vahab_mirrokni", labelFa: "وهاب میررکنی", labelEn: "Vahab Mirrokni", status: "خارج از ایران / پل بین‌المللی",
    orgs: ["org_google_research"], clusters: ["cluster_data_optimization"],
    fields: ["Algorithms", "Optimization", "Graph Learning", "Computational Economics", "ML Systems"],
    description: "پژوهشگر Google Research در الگوریتم، بهینه‌سازی، graph learning و ML systems." },
  { id: "person_hamed_hassani", labelFa: "حامد حسنی", labelEn: "Hamed Hassani", status: "خارج از ایران / پل بین‌المللی",
    orgs: ["org_upenn", "org_google_research"], clusters: ["cluster_data_optimization"],
    fields: ["Foundations of Data Science", "Optimization", "ML Theory", "Federated Learning"],
    description: "پژوهشگر مبانی علم داده، بهینه‌سازی، نظریه یادگیری ماشین و federated learning." },
  { id: "person_amin_karbasi", labelFa: "امین کرباسی", labelEn: "Amin Karbasi", status: "خارج از ایران / پل بین‌المللی",
    orgs: ["org_cisco_foundation_ai", "org_stanford"], clusters: ["cluster_data_optimization", "cluster_llm_open_ai"],
    fields: ["Foundation AI", "Submodular Optimization", "ML Theory", "AI Safety", "Reliability"],
    description: "فعال در foundation AI، نظریه ML، بهینه‌سازی و AI safety/reliability." },
  { id: "person_maryam_fazel", labelFa: "مریم فاضل", labelEn: "Maryam Fazel", status: "خارج از ایران / پل بین‌المللی",
    orgs: ["org_uw"], clusters: ["cluster_data_optimization"],
    fields: ["Optimization in ML/AI", "Learning and Control", "Reinforcement Learning", "Foundations of Data Science"],
    description: "پژوهشگر بهینه‌سازی، کنترل، RL و مبانی علم داده." },
  { id: "person_reza_zadeh", labelFa: "رضا زاده", labelEn: "Reza Zadeh", status: "خارج از ایران / پل بین‌المللی",
    orgs: ["org_matroid", "org_stanford"], clusters: ["cluster_product_industrial_ai"],
    fields: ["Industrial Computer Vision", "Distributed ML", "Applied Mathematics", "Data Infrastructure"],
    description: "بنیان‌گذار Matroid و فعال در computer vision صنعتی، distributed ML و زیرساخت داده." },
  { id: "person_peyman_milanfar", labelFa: "پیمان میلانفر", labelEn: "Peyman Milanfar", status: "خارج از ایران / پل بین‌المللی",
    orgs: ["org_google_research"], clusters: ["cluster_product_industrial_ai"],
    fields: ["Computational Imaging", "Image Processing", "Super-Resolution", "Mobile Photography"],
    description: "پژوهشگر تصویربرداری محاسباتی، پردازش تصویر و super-resolution در Google Research." },
  { id: "person_mohammad_rastegari", labelFa: "محمد رستگاری", labelEn: "Mohammad Rastegari", status: "خارج از ایران / پل بین‌المللی",
    orgs: ["org_elastixai"], clusters: ["cluster_product_industrial_ai"],
    fields: ["Edge AI", "Efficient Inference", "AI Hardware/Software Co-design", "LLM Inference"],
    description: "فعال در edge AI، inference بهینه، طراحی مشترک سخت‌افزار/نرم‌افزار و زیرساخت اجرای LLM. سابقه: Xnor.ai، Apple، Meta، UW." },
  { id: "person_hanie_sedghi", labelFa: "هانیه صدقی", labelEn: "Hanie Sedghi", status: "خارج از ایران / پل بین‌المللی",
    orgs: ["org_google_deepmind"], clusters: ["cluster_llm_open_ai", "cluster_data_optimization"],
    fields: ["Robust Planning", "Scientific Reasoning", "Foundation Models", "Deep Learning Science"],
    description: "پژوهشگر DeepMind در foundation models، scientific reasoning و robust planning." },
  { id: "person_baharan_mirzasoleiman", labelFa: "بهاران میرزاسلیمان", labelEn: "Baharan Mirzasoleiman", status: "خارج از ایران / پل بین‌المللی",
    orgs: ["org_ucla", "org_bigml"], clusters: ["cluster_data_optimization"],
    fields: ["Efficient ML", "Robust ML", "Coreset Selection", "Data Quality", "Scalable Learning"],
    description: "فعال در efficient/robust ML، کیفیت داده، coreset selection و یادگیری مقیاس‌پذیر." },
  { id: "person_mohammad_soleymani", labelFa: "محمد سلیمانی", labelEn: "Mohammad Soleymani", status: "خارج از ایران / پل بین‌المللی",
    orgs: ["org_usc_ict", "org_ihp_lab"], clusters: ["cluster_multimodal_social_ai"],
    fields: ["Multimodal ML", "Social AI", "Behavior Understanding", "Affective Computing"],
    description: "پژوهشگر USC ICT و مدیر IHP Lab؛ فعال در multimodal ML، social AI و affective computing." },
  { id: "person_hamid_rabiee", labelFa: "حمیدرضا ربیعی", labelEn: "Hamid R. Rabiee", status: "داخل ایران",
    orgs: ["org_sharif_university", "org_dml_sharif"], clusters: ["cluster_data_optimization", "cluster_iran_academia"],
    fields: ["Machine Learning", "Complex Networks", "Multimedia Networks", "Bioinformatics", "Data Science"],
    description: "استاد گروه هوش مصنوعی دانشکده مهندسی کامپیوتر شریف؛ مرتبط با DML و پژوهش‌های ML، علم داده، شبکه‌های پیچیده و بیوانفورماتیک." },
  { id: "person_ehsaneddin_asgari", labelFa: "احسان‌الدین عسگری", labelEn: "Ehsaneddin Asgari", status: "خارج از ایران / پل بین‌المللی",
    orgs: ["org_qcri"], clusters: ["cluster_llm_open_ai", "cluster_persian_nlp_enterprise", "cluster_multimodal_social_ai"],
    fields: ["Multilingual NLP", "Multimodal NLP", "Language Modeling", "Bio-sequence Modeling", "Multilingual IR"],
    description: "پژوهشگر QCRI در پردازش زبان چندزبانه و چندوجهی، مدل‌سازی زبان و کاربردهای زیستی/شیمیایی." },
  { id: "person_armin_salimi_badr", labelFa: "آرمین سلیمی بدر", labelEn: "Armin Salimi Badr", status: "داخل ایران",
    orgs: ["org_shahid_beheshti_university"], clusters: ["cluster_robotics_hri", "cluster_iran_academia"],
    fields: ["Computational Intelligence", "Cognitive Robotics", "Autonomous Robots", "Fuzzy Logic", "Deep Reinforcement Learning"],
    description: "عضو هیئت علمی دانشگاه شهید بهشتی؛ فعال در روباتیک شناختی، روبات‌های خودمختار، منطق فازی و یادگیری تقویتی عمیق." },
  { id: "person_mohsen_ebrahimi_moghaddam", labelFa: "محسن ابراهیمی مقدم", labelEn: "Mohsen Ebrahimi Moghaddam", status: "داخل ایران",
    orgs: ["org_shahid_beheshti_university"], clusters: ["cluster_vision_medical", "cluster_persian_nlp_enterprise", "cluster_iran_academia"],
    fields: ["Computer Vision", "Image Processing", "Medical Imaging", "Organizational AI Assistants"],
    description: "استاد و رئیس دانشکده مهندسی و علوم کامپیوتر دانشگاه شهید بهشتی؛ مرتبط با پروژه دستیار هوش مصنوعی دانشگاه و حوزه‌های بینایی ماشین و تصویربرداری پزشکی." },
  { id: "person_hamid_beigy", labelFa: "حمید بیگی", labelEn: "Hamid Beigy", status: "داخل ایران",
    orgs: ["org_sharif_university"], clusters: ["cluster_data_optimization", "cluster_persian_nlp_enterprise", "cluster_iran_academia"],
    fields: ["Theoretical Machine Learning", "Deep Learning", "Stream Data Mining", "NLP", "Information Retrieval", "Data Science"],
    description: "استاد گروه هوش مصنوعی دانشکده مهندسی کامپیوتر شریف؛ فعال در یادگیری ماشین نظری، داده‌کاوی، NLP و بازیابی اطلاعات." },
  { id: "person_mohammad_hossein_rohban", labelFa: "محمدحسین رهبان", labelEn: "Mohammad Hossein Rohban", status: "داخل ایران",
    orgs: ["org_sharif_university"], clusters: ["cluster_vision_medical", "cluster_iran_academia"],
    fields: ["Biomedical Image Analysis", "Computer Vision", "Machine Learning", "Deep Learning", "OOD Detection", "Anomaly Detection"],
    description: "دانشیار گروه هوش مصنوعی شریف؛ فعال در بینایی ماشین، تحلیل تصویر زیست‌پزشکی، یادگیری عمیق، OOD و anomaly detection." },
];

/* normalize an expertise field into a stable Domain id/slug */
function domainSlug(field) {
  return "domain_" + field.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
}

/* Seed the Iranian AI network as a separate :AINode subgraph.
   Idempotent by default: existing :AINode data is never overwritten or deleted
   (ON CREATE SET). Pass reset=true to wipe + rebuild the subgraph. */
async function seedAiNetwork(session, reset) {
  if (reset) {
    console.log("[seed:reset] wiping + rebuilding Iranian AI network (:AINode)…");
    await session.run("MATCH (n:AINode) DETACH DELETE n");
  } else {
    console.log("[seed] ensuring Iranian AI network (:AINode) exists (create-only)…");
  }

  const orgById = Object.fromEntries([...AI_ORGS, AI_COMPANY].map((o) => [o.id, o]));
  let nodes = 0, edges = 0;

  // ON CREATE SET → only writes properties when the node is first created, so a
  // re-run never clobbers existing data. (After a reset the node was deleted, so
  // it is always "created" here and gets the full property set.)
  const upsert = async (label, props) => {
    await session.run(
      `MERGE (n:AINode { id: $id }) ON CREATE SET n:${label}, n += $props`,
      { id: props.id, props }
    );
  };
  const rel = async (aId, type, bId) => {
    await session.run(
      `MATCH (a:AINode { id: $aId }) MATCH (b:AINode { id: $bId }) MERGE (a)-[:${type}]->(b)`,
      { aId, bId }
    );
    edges++;
  };

  // 1) locations
  for (const l of AI_LOCATIONS) {
    await upsert("Location", { id: l.id, slug: l.id, labelFa: l.labelFa, labelEn: l.labelEn, type: "location" });
    nodes++;
  }
  // 2) clusters
  for (const c of AI_CLUSTERS) {
    await upsert("Cluster", { id: c.id, slug: c.id, labelFa: c.labelFa, labelEn: c.labelEn, type: "cluster", tags: [c.labelFa, c.labelEn] });
    nodes++;
  }
  // 3) organizations (institutions + non-Rade companies) + LOCATED_IN + PART_OF
  for (const o of AI_ORGS) {
    await upsert("Organization", {
      id: o.id, slug: o.id, labelFa: o.labelFa, labelEn: o.labelEn, type: o.type || "institution",
      tags: [o.labelFa, o.labelEn], sources: AI_SOURCES,
    });
    nodes++;
    if (o.location) await rel(o.id, "LOCATED_IN", o.location);
    if (o.partOf) await rel(o.id, "PART_OF", o.partOf);
  }
  // 4) products
  for (const p of AI_PRODUCTS) {
    await upsert("Product", { id: p.id, slug: p.id, labelFa: p.labelFa, labelEn: p.labelEn, type: "product" });
    nodes++;
  }
  // 5) domains — deduped across all people + company fields
  const domains = new Map();
  for (const p of [...AI_PEOPLE, AI_COMPANY]) for (const f of p.fields || []) domains.set(domainSlug(f), f);
  for (const [slug, f] of domains) {
    await upsert("Domain", { id: slug, slug, labelFa: f, labelEn: f, type: "domain", tags: [f] });
    nodes++;
  }
  // 6) people + BELONGS_TO / AFFILIATED_WITH / WORKS_ON
  for (const p of AI_PEOPLE) {
    const orgLabels = p.orgs.flatMap((id) => (orgById[id] ? [orgById[id].labelFa, orgById[id].labelEn] : []));
    await upsert("Person", {
      id: p.id, slug: p.id, labelFa: p.labelFa, labelEn: p.labelEn, type: "person",
      status: p.status, description: p.description, fields: p.fields,
      affiliations: p.orgs, clusters: p.clusters,
      tags: [p.labelFa, p.labelEn, p.status, ...orgLabels, ...p.fields], sources: AI_SOURCES,
    });
    nodes++;
    for (const cid of p.clusters) await rel(p.id, "BELONGS_TO", cid);
    for (const oid of p.orgs) await rel(p.id, "AFFILIATED_WITH", oid);
    for (const f of p.fields) await rel(p.id, "WORKS_ON", domainSlug(f));
  }
  // 7) company (Rade AI) + its cluster / domain / product links
  await upsert("Organization", {
    id: AI_COMPANY.id, slug: AI_COMPANY.id, labelFa: AI_COMPANY.labelFa, labelEn: AI_COMPANY.labelEn,
    type: "company", location: AI_COMPANY.location, description: AI_COMPANY.description, fields: AI_COMPANY.fields,
    clusters: AI_COMPANY.clusters, tags: [AI_COMPANY.labelFa, AI_COMPANY.labelEn, ...AI_COMPANY.fields], sources: AI_SOURCES,
  });
  nodes++;
  await rel(AI_COMPANY.id, "LOCATED_IN", AI_COMPANY.location);
  for (const cid of AI_COMPANY.clusters) await rel(AI_COMPANY.id, "BELONGS_TO", cid);
  for (const f of AI_COMPANY.fields) await rel(AI_COMPANY.id, "WORKS_ON", domainSlug(f));
  for (const pid of AI_COMPANY.products) await rel(AI_COMPANY.id, "OFFERS", pid);

  console.log(`[seed] AI network: ${nodes} nodes, ${edges} relationships`);
  return { nodes, edges };
}

/* Seed the Injection-Framework graph (:GraphNode).

   Default (reset=false): SAFE / IDEMPOTENT / INITIAL-ONLY.
     - Never deletes or detaches anything.
     - Uses ON CREATE SET, so existing nodes/relationships are left completely
       untouched. Admin edits, admin-created nodes/links, and soft-deleted
       (isDeleted=true) records all survive a re-run. New seed entries added to
       graph-seed-data.js are still created.

   reset=true: DESTRUCTIVE. Wipes all :GraphNode data and rebuilds from the seed
     file. Admin edits are lost. Only run via `npm run seed:reset`. */
async function seed(reset) {
  const tag = reset ? "seed:reset" : "seed";
  const session = getSession();
  try {
    if (reset) {
      console.log(`[${tag}] DESTRUCTIVE: clearing existing :GraphNode data…`);
      await session.run("MATCH (n:GraphNode) DETACH DELETE n");
    } else {
      console.log(`[${tag}] idempotent create-only seed (existing data is preserved)…`);
    }

    const nodes = Object.values(DATA);
    console.log(`[${tag}] ensuring ${nodes.length} nodes…`);
    const now = new Date().toISOString();

    // 1) Create every node ONLY if it doesn't already exist. ON CREATE SET means
    //    a re-run never overwrites an Admin-edited title/description/content/etc,
    //    never changes a changed type/category, and never resurrects a
    //    soft-deleted node (its isDeleted=true stays as the Admin left it).
    for (const node of nodes) {
      const label = extraLabel(node.type);
      const fa = DATA_FA[node.id] || {};
      // ON CREATE SET ONLY: bilingual fields are written when the node is first
      // created. A re-run never overwrites them, so admin-edited Persian/English
      // content is always preserved. English (*En) mirrors the English base;
      // Persian (*Fa) comes from the shared DATA_FA overlay.
      await session.run(
        `
        MERGE (n:GraphNode { id: $id })
        ON CREATE SET n:${label},
            n.title = $title,
            n.subtitle = '',
            n.category = $category,
            n.type = $type,
            n.description = $description,
            n.whyItMatters = $whyItMatters,
            n.content = '',
            n.examples = $examples,
            n.tags = [],
            n.sources = [],
            n.titleEn = $title, n.titleFa = $faTitle,
            n.subtitleEn = '', n.subtitleFa = '',
            n.descriptionEn = $description, n.descriptionFa = $faDescription,
            n.whyItMattersEn = $whyItMatters, n.whyItMattersFa = $faWhy,
            n.contentEn = '', n.contentFa = '',
            n.examplesEn = $examples, n.examplesFa = $faExamples,
            n.tagsEn = [], n.tagsFa = [], n.sourcesEn = [], n.sourcesFa = [],
            n.translationStatus = 'seeded',
            n.translationUpdatedAt = $now,
            n.translatedFrom = null,
            n.manuallyEditedLocales = [],
            n.slug = $id,
            n.createdAt = $now,
            n.updatedAt = $now,
            n.createdBy = 'seed',
            n.updatedBy = 'seed',
            n.isDeleted = false
        `,
        {
          id: node.id,
          title: node.title,
          category: node.category || "",
          type: node.type,
          description: node.description || "",
          whyItMatters: node.whyItMatters || "",
          examples: Array.isArray(node.examples) ? node.examples : [],
          faTitle: fa.title || "",
          faDescription: fa.description || "",
          faWhy: fa.whyItMatters || "",
          faExamples: Array.isArray(fa.examples) ? fa.examples : [],
          now,
        }
      );
    }

    // 2) Create relationships from each node's children array (create-only).
    //    ON CREATE SET preserves any Admin reorder/edit and never un-deletes a
    //    soft-deleted relationship on re-run.
    let relCount = 0;
    for (const node of nodes) {
      if (!Array.isArray(node.children)) continue;
      const relType = relTypeFor(node.id);
      for (let i = 0; i < node.children.length; i++) {
        const childId = node.children[i];
        await session.run(
          `
          MATCH (p:GraphNode { id: $parentId })
          MATCH (c:GraphNode { id: $childId })
          MERGE (p)-[r:${relType}]->(c)
          ON CREATE SET r.id = $relId,
              r.order = $order,
              r.label = '',
              r.labelFa = '', r.labelEn = '',
              r.descriptionFa = '', r.descriptionEn = '',
              r.direction = 'out',
              r.weight = 1,
              r.createdAt = $now,
              r.updatedAt = $now,
              r.createdBy = 'seed',
              r.updatedBy = 'seed',
              r.isDeleted = false
          `,
          { parentId: node.id, childId, order: i, relId: uuid(), now }
        );
        relCount++;
      }
    }

    console.log(`[${tag}] ensured ${relCount} relationships`);

    // Additive: Iranian AI/Data/Robotics network as a separate :AINode subgraph.
    await seedAiNetwork(session, reset);

    console.log(`[${tag}] done ✓`);
  } catch (err) {
    console.error(`[${tag}] FAILED:`, err.message);
    process.exitCode = 1;
  } finally {
    await session.close();
    await closeDriver();
  }
}

/* Destructive reset is opt-in only: `npm run seed:reset` (or `node seed.js --reset`). */
const RESET = process.argv.includes("--reset") || process.env.SEED_RESET === "true";
seed(RESET);
