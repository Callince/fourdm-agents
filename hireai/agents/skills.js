// Skills catalog — the set of methods and skills the user can attach to a
// mandate as hard requirements (Agent 1 form). Selected ids are stored on the
// mandate and injected into every downstream agent prompt as constraints the
// agent must honour.
//
// Two kinds of entry:
//   • ids matching a real Claude skill (research, data, document skills) — these
//     name a method the agent should apply and a deliverable convention it
//     should follow.
//   • `hireai:` ids — HireAI's own talent methods. There is no external skill
//     behind these; they are named, well-understood recruiting disciplines that
//     become explicit requirements in the prompt, which is exactly how the
//     external ones function too.

const SKILLS = [
  // --- Sourcing & talent identification ---
  { id: 'hireai:boolean-sourcing',            name: 'Boolean & X-ray Sourcing',          group: 'Sourcing & Identification' },
  { id: 'hireai:talent-mapping',              name: 'Talent Mapping',                    group: 'Sourcing & Identification' },
  { id: 'hireai:competitor-raiding',          name: 'Competitor Bench Raiding',          group: 'Sourcing & Identification' },
  { id: 'hireai:passive-candidate-outreach',  name: 'Passive Candidate Outreach',        group: 'Sourcing & Identification' },
  { id: 'hireai:referral-network-activation', name: 'Referral Network Activation',       group: 'Sourcing & Identification' },
  { id: 'hireai:alumni-boomerang',            name: 'Alumni & Boomerang Sourcing',       group: 'Sourcing & Identification' },
  { id: 'hireai:diversity-sourcing',          name: 'Diversity Sourcing',                group: 'Sourcing & Identification' },

  // --- Assessment & selection ---
  { id: 'hireai:structured-interview-design', name: 'Structured Interview Design',       group: 'Assessment & Selection' },
  { id: 'hireai:competency-framework',        name: 'Competency Framework Mapping',      group: 'Assessment & Selection' },
  { id: 'hireai:scorecard-design',            name: 'Balanced Scorecard Design',         group: 'Assessment & Selection' },
  { id: 'hireai:work-sample-design',          name: 'Work Sample & Case Design',         group: 'Assessment & Selection' },
  { id: 'hireai:reference-diligence',         name: 'Reference & Background Diligence',  group: 'Assessment & Selection' },
  { id: 'hireai:bias-audit',                  name: 'Bias Audit of Criteria',            group: 'Assessment & Selection' },
  { id: 'hireai:leadership-assessment',       name: 'Leadership & Potential Assessment', group: 'Assessment & Selection' },

  // --- Strategy, EVP & employer brand ---
  { id: 'hireai:evp-design',                  name: 'EVP Design',                        group: 'Strategy, EVP & Brand' },
  { id: 'hireai:workforce-planning',          name: 'Workforce Planning',                group: 'Strategy, EVP & Brand' },
  { id: 'hireai:org-design',                  name: 'Org Design & Role Scoping',         group: 'Strategy, EVP & Brand' },
  { id: 'hireai:succession-planning',         name: 'Succession Planning',               group: 'Strategy, EVP & Brand' },
  { id: 'hireai:retention-strategy',          name: 'Retention & Attrition Strategy',    group: 'Strategy, EVP & Brand' },
  { id: 'anthropic-skills:brand-strategy-director', name: 'Employer Brand Strategy',     group: 'Strategy, EVP & Brand' },
  { id: 'anthropic-skills:linkedin-content-intelligence', name: 'LinkedIn Content Intelligence', group: 'Strategy, EVP & Brand' },

  // --- Compensation & market ---
  { id: 'hireai:comp-benchmarking',           name: 'Compensation Benchmarking',         group: 'Compensation & Market' },
  { id: 'hireai:offer-modelling',             name: 'Offer Modelling & Negotiation',     group: 'Compensation & Market' },
  { id: 'hireai:counter-offer-defence',       name: 'Counter-offer Defence',             group: 'Compensation & Market' },
  { id: 'hireai:cost-per-hire',               name: 'Cost-per-Hire Modelling',           group: 'Compensation & Market' },
  { id: 'hireai:equity-esop',                 name: 'Equity / ESOP Structuring',         group: 'Compensation & Market' },

  // --- Research & intelligence ---
  { id: 'brightdata-plugin:live-research',    name: 'Live Deep Research',                group: 'Research & Intelligence' },
  { id: 'brightdata-plugin:competitive-intel',name: 'Competitive Intelligence (live)',   group: 'Research & Intelligence' },
  { id: 'brightdata-plugin:brand-listening',  name: 'Employer Reputation Listening',     group: 'Research & Intelligence' },
  { id: 'design:research-synthesis',          name: 'Research Synthesis',                group: 'Research & Intelligence' },
  { id: 'design:user-research',               name: 'Candidate Interview Research',      group: 'Research & Intelligence' },
  { id: 'anthropic-skills:humanlike-reasoning', name: 'Human-like Reasoning',            group: 'Research & Intelligence' },

  // --- People analytics & compliance ---
  { id: 'hireai:pipeline-analytics',          name: 'Pipeline & Funnel Analytics',       group: 'Analytics & Compliance' },
  { id: 'hireai:quality-of-hire',             name: 'Quality-of-Hire Modelling',         group: 'Analytics & Compliance' },
  { id: 'hireai:attrition-modelling',         name: 'Attrition Risk Modelling',          group: 'Analytics & Compliance' },
  { id: 'hireai:labour-compliance',           name: 'Labour Law & Hiring Compliance',    group: 'Analytics & Compliance' },
  { id: 'hireai:data-privacy',                name: 'Candidate Data Privacy (GDPR/DPDP)',group: 'Analytics & Compliance' },
  { id: 'dataviz',                            name: 'Data Visualization',                group: 'Analytics & Compliance' },

  // --- Deliverables ---
  { id: 'anthropic-skills:pptx',              name: 'Presentation Deck',                 group: 'Deliverables' },
  { id: 'anthropic-skills:docx',              name: 'Document / Report',                 group: 'Deliverables' },
  { id: 'anthropic-skills:xlsx',              name: 'Spreadsheet Modelling',             group: 'Deliverables' },
  { id: 'anthropic-skills:pdf',               name: 'PDF Deliverable',                   group: 'Deliverables' }
];

module.exports = { SKILLS };
