/* Restore the historical 100-condition matrix, with traceable observation matching.
 * Matrix provenance: BHWcrewOS 829f91a066b3f074b9a65661cca966fb4e3d112d,
 * bhw-positive-ana.html, CONDS. Reference workup text requires clinician review.
 * Shared browser/server implementation. No disease probabilities or orders. */
(function(root,factory){
  if(typeof module==='object'&&module.exports)module.exports=factory(require('./positive-ana-icap.js'));
  else root.BHW_ANA_DIFFERENTIAL=factory(root.BHW_ICAP);
})(typeof globalThis!=='undefined'?globalThis:this,function(ICAP){
'use strict';
const VERSION='evidence-first-matrix-2026-12-01-v1';
const MODE='evidence-first-clinician-review';
const MATRIX=[
  {
    "name": "Systemic lupus erythematosus (SLE)",
    "abs": "Anti-dsDNA, Anti-Sm, Anti-Ro/SSA, Anti-La/SSB, antiphospholipid Abs",
    "patternRaw": "Homogeneous; Speckled",
    "patterns": [
      "homogeneous",
      "speckled"
    ],
    "labs": "CBC, CMP, UA/UPCR, C3/C4, anti-dsDNA, aPL panel",
    "imaging": "Renal biopsy if nephritis; echo if serositis",
    "organ": "Multi-system (CTD)",
    "redflags": "Nephritis, CNS lupus, hemolytic anemia, thrombosis",
    "id": 1
  },
  {
    "name": "Subacute cutaneous lupus erythematosus (SCLE)",
    "abs": "Anti-Ro/SSA (common), Anti-La/SSB",
    "patternRaw": "Speckled",
    "patterns": [
      "speckled"
    ],
    "labs": "ANA, SSA/SSB, skin exam; consider meds trigger",
    "imaging": "Skin biopsy if unclear",
    "organ": "Skin (CTD overlap)",
    "redflags": "Widespread photosensitive rash; systemic features",
    "id": 2
  },
  {
    "name": "Discoid lupus erythematosus",
    "abs": "May have SSA/SSB; usually none specific",
    "patternRaw": "Often negative/low-titer; Speckled",
    "patterns": [
      "speckled"
    ],
    "labs": "ANA, CBC if systemic symptoms",
    "imaging": "Skin biopsy",
    "organ": "Skin",
    "redflags": "Scarring alopecia; progression to systemic disease (minority)",
    "id": 3
  },
  {
    "name": "Antiphospholipid syndrome (APS)",
    "abs": "Lupus anticoagulant, anticardiolipin IgG/IgM, anti-β2GP1",
    "patternRaw": "Often negative; may be positive in SLE",
    "patterns": [],
    "labs": "aPL panel repeated ≥12 wks, CBC, PT/INR baseline",
    "imaging": "Doppler/CT as indicated for thrombosis",
    "organ": "Hematologic/Vascular",
    "redflags": "Arterial/venous thrombosis, pregnancy loss, catastrophic APS",
    "id": 4
  },
  {
    "name": "Sjögren syndrome",
    "abs": "Anti-Ro/SSA, Anti-La/SSB; RF",
    "patternRaw": "Speckled",
    "patterns": [
      "speckled"
    ],
    "labs": "SSA/SSB, RF, ESR/CRP, IgG; Schirmer test",
    "imaging": "Salivary gland biopsy/US as needed",
    "organ": "Exocrine glands",
    "redflags": "Parotid enlargement, lymphoma risk, neuropathy",
    "id": 5
  },
  {
    "name": "Systemic sclerosis (diffuse)",
    "abs": "Anti-Scl-70 (topo I)",
    "patternRaw": "Nucleolar; Speckled",
    "patterns": [
      "speckled",
      "nucleolar"
    ],
    "labs": "ANA, Scl-70, CMP, CK",
    "imaging": "HRCT chest; echo; PFTs",
    "organ": "Skin/Vascular/CTD",
    "redflags": "Pulmonary HTN, ILD, renal crisis",
    "id": 6
  },
  {
    "name": "Systemic sclerosis (limited/CREST)",
    "abs": "Anti-centromere",
    "patternRaw": "Centromere",
    "patterns": [
      "centromere"
    ],
    "labs": "ANA, centromere Ab, CMP",
    "imaging": "Echo; PFTs; HRCT if symptoms",
    "organ": "Skin/Vascular/CTD",
    "redflags": "Pulmonary HTN, digital ulcers",
    "id": 7
  },
  {
    "name": "Mixed connective tissue disease (MCTD)",
    "abs": "Anti-U1 RNP (high titer)",
    "patternRaw": "Speckled",
    "patterns": [
      "speckled"
    ],
    "labs": "RNP, CBC, CMP, UA",
    "imaging": "Echo/PFTs if dyspnea",
    "organ": "Multi-system (CTD overlap)",
    "redflags": "Pulmonary HTN, myositis, serositis",
    "id": 8
  },
  {
    "name": "Undifferentiated connective tissue disease (UCTD)",
    "abs": "Variable (SSA/RNP common)",
    "patternRaw": "Speckled (often)",
    "patterns": [
      "speckled"
    ],
    "labs": "ANA with ENA panel; CBC/CMP/UA",
    "imaging": "Targeted per symptoms",
    "organ": "Multi-system (CTD overlap)",
    "redflags": "Progression to defined CTD; organ involvement",
    "id": 9
  },
  {
    "name": "Polymyositis",
    "abs": "Anti-Jo-1; other myositis-specific Abs",
    "patternRaw": "Cytoplasmic; Speckled",
    "patterns": [
      "speckled",
      "cytoplasmic"
    ],
    "labs": "CK/aldolase, AST/ALT, ESR/CRP, myositis panel",
    "imaging": "EMG; MRI muscle; biopsy",
    "organ": "Muscle",
    "redflags": "Resp failure, dysphagia, ILD",
    "id": 10
  },
  {
    "name": "Dermatomyositis",
    "abs": "Mi-2, TIF1-γ, MDA5",
    "patternRaw": "Speckled",
    "patterns": [
      "speckled"
    ],
    "labs": "CK, myositis panel; malignancy screen",
    "imaging": "MRI; biopsy; HRCT if ILD",
    "organ": "Muscle/Skin",
    "redflags": "ILD (esp MDA5), malignancy association",
    "id": 11
  },
  {
    "name": "Antisynthetase syndrome",
    "abs": "Anti-Jo-1, PL-7, PL-12",
    "patternRaw": "Cytoplasmic; Speckled",
    "patterns": [
      "speckled",
      "cytoplasmic"
    ],
    "labs": "CK, myositis panel, PFTs",
    "imaging": "HRCT chest",
    "organ": "Muscle/Lung",
    "redflags": "Rapidly progressive ILD",
    "id": 12
  },
  {
    "name": "Immune-mediated necrotizing myopathy",
    "abs": "Anti-SRP, anti-HMGCR",
    "patternRaw": "Often negative; variable",
    "patterns": [],
    "labs": "CK very high, myositis panel",
    "imaging": "Muscle biopsy",
    "organ": "Muscle",
    "redflags": "Severe weakness; rhabdo",
    "id": 13
  },
  {
    "name": "Eosinophilic granulomatosis with polyangiitis (EGPA)",
    "abs": "p-ANCA (MPO) in subset",
    "patternRaw": "Often negative",
    "patterns": [],
    "labs": "CBC eos, IgE, ANCA, ESR/CRP",
    "imaging": "CT chest; biopsy",
    "organ": "Vasculitis (lung)",
    "redflags": "Asthma with vasculitis, neuropathy, cardiac involvement",
    "id": 14
  },
  {
    "name": "Granulomatosis with polyangiitis (GPA)",
    "abs": "c-ANCA (PR3)",
    "patternRaw": "Often negative",
    "patterns": [],
    "labs": "ANCA, UA/UPCR, creatinine, ESR/CRP",
    "imaging": "CT sinuses/chest; biopsy",
    "organ": "Vasculitis (ENT/lung/kidney)",
    "redflags": "Pulmonary hemorrhage, rapidly progressive GN",
    "id": 15
  },
  {
    "name": "Microscopic polyangiitis (MPA)",
    "abs": "p-ANCA (MPO)",
    "patternRaw": "Often negative",
    "patterns": [],
    "labs": "ANCA, UA/UPCR, creatinine",
    "imaging": "Kidney biopsy",
    "organ": "Vasculitis (kidney/lung)",
    "redflags": "Pulmonary hemorrhage, RPGN",
    "id": 16
  },
  {
    "name": "Polyarteritis nodosa (PAN)",
    "abs": "None specific; Hep B association",
    "patternRaw": "Negative",
    "patterns": [],
    "labs": "ESR/CRP, Hep B/C, CMP, UA",
    "imaging": "Angiography; biopsy",
    "organ": "Medium-vessel vasculitis",
    "redflags": "Mesenteric ischemia, neuropathy",
    "id": 17
  },
  {
    "name": "Takayasu arteritis",
    "abs": "None specific",
    "patternRaw": "Negative",
    "patterns": [],
    "labs": "ESR/CRP, CMP",
    "imaging": "CTA/MRA/PET",
    "organ": "Large-vessel vasculitis",
    "redflags": "Stroke, limb ischemia",
    "id": 18
  },
  {
    "name": "Giant cell arteritis",
    "abs": "None specific",
    "patternRaw": "Negative",
    "patterns": [],
    "labs": "ESR/CRP, CBC (plt)",
    "imaging": "Temporal artery biopsy; US",
    "organ": "Large-vessel vasculitis",
    "redflags": "Vision loss, aortic aneurysm",
    "id": 19
  },
  {
    "name": "Behçet disease",
    "abs": "None specific; HLA-B51 assoc",
    "patternRaw": "Negative",
    "patterns": [],
    "labs": "ESR/CRP; pathergy test",
    "imaging": "Eye exam; imaging per clots",
    "organ": "Vasculitis (multisystem)",
    "redflags": "Uveitis, CNS disease, thrombosis",
    "id": 20
  },
  {
    "name": "Rheumatoid arthritis (seropositive)",
    "abs": "RF, anti-CCP",
    "patternRaw": "Usually negative/low ANA",
    "patterns": [],
    "labs": "RF/CCP, ESR/CRP, CBC/CMP",
    "imaging": "X-ray/US/MRI joints",
    "organ": "Joints",
    "redflags": "ILD, vasculitis, cervical instability",
    "id": 21
  },
  {
    "name": "Rheumatoid arthritis (seronegative)",
    "abs": "RF/CCP negative",
    "patternRaw": "Variable/low",
    "patterns": [],
    "labs": "ESR/CRP; imaging",
    "imaging": "X-ray/US/MRI",
    "organ": "Joints",
    "redflags": "Erosive disease despite seronegativity",
    "id": 22
  },
  {
    "name": "Juvenile idiopathic arthritis",
    "abs": "None specific",
    "patternRaw": "ANA often positive (esp oligo)",
    "patterns": [],
    "labs": "ESR/CRP; ANA; CBC",
    "imaging": "Eye screening for uveitis",
    "organ": "Joints (peds)",
    "redflags": "Uveitis, growth issues",
    "id": 23
  },
  {
    "name": "Ankylosing spondylitis",
    "abs": "HLA-B27 (not antibody)",
    "patternRaw": "Negative",
    "patterns": [],
    "labs": "CRP/ESR; HLA-B27",
    "imaging": "MRI SI joints",
    "organ": "Spine/SI joints",
    "redflags": "Uveitis, spinal fusion",
    "id": 24
  },
  {
    "name": "Psoriatic arthritis",
    "abs": "None specific",
    "patternRaw": "Negative",
    "patterns": [],
    "labs": "ESR/CRP",
    "imaging": "X-ray/US/MRI",
    "organ": "Joints/Skin",
    "redflags": "Enthesitis; joint damage",
    "id": 25
  },
  {
    "name": "Reactive arthritis",
    "abs": "HLA-B27 in subset",
    "patternRaw": "Negative",
    "patterns": [],
    "labs": "CRP/ESR; STI tests",
    "imaging": "Imaging as needed",
    "organ": "Joints",
    "redflags": "Uveitis; persistent arthritis",
    "id": 26
  },
  {
    "name": "Systemic juvenile idiopathic arthritis (Still)",
    "abs": "None specific",
    "patternRaw": "Negative",
    "patterns": [],
    "labs": "Ferritin, ESR/CRP, CBC",
    "imaging": "Imaging per organ",
    "organ": "Systemic/Peds",
    "redflags": "Macrophage activation syndrome",
    "id": 27
  },
  {
    "name": "Adult-onset Still disease",
    "abs": "None specific",
    "patternRaw": "Negative",
    "patterns": [],
    "labs": "Ferritin, ESR/CRP, CBC",
    "imaging": "Imaging per organ",
    "organ": "Systemic",
    "redflags": "MAS/HLH-like syndrome",
    "id": 28
  },
  {
    "name": "Hashimoto thyroiditis",
    "abs": "Anti-TPO, anti-thyroglobulin",
    "patternRaw": "Often positive (low)",
    "patterns": [],
    "labs": "TSH, free T4, TPO/Tg Abs",
    "imaging": "Thyroid US if nodules/goiter",
    "organ": "Thyroid",
    "redflags": "Myxedema, severe hypothyroidism",
    "id": 29
  },
  {
    "name": "Graves disease",
    "abs": "TSI/TRAb",
    "patternRaw": "Often negative",
    "patterns": [],
    "labs": "TSH, free T4/T3, TRAb/TSI",
    "imaging": "Radioiodine uptake scan (if needed)",
    "organ": "Thyroid",
    "redflags": "Thyroid storm, orbitopathy",
    "id": 30
  },
  {
    "name": "Type 1 diabetes mellitus",
    "abs": "GAD65, IA-2, ZnT8, insulin Ab",
    "patternRaw": "Negative",
    "patterns": [],
    "labs": "A1c, fasting glucose, C-peptide, autoantibodies",
    "imaging": "NA",
    "organ": "Pancreas",
    "redflags": "DKA, severe hypoglycemia",
    "id": 31
  },
  {
    "name": "Autoimmune polyglandular syndrome type 1",
    "abs": "AIRE-related; organ-specific Abs",
    "patternRaw": "Variable",
    "patterns": [],
    "labs": "Endocrine panels per gland",
    "imaging": "NA",
    "organ": "Endocrine",
    "redflags": "Adrenal crisis, hypocalcemia",
    "id": 32
  },
  {
    "name": "Autoimmune polyglandular syndrome type 2",
    "abs": "TPO, 21-hydroxylase, GAD, others",
    "patternRaw": "Variable",
    "patterns": [],
    "labs": "Cortisol/ACTH, TSH/T4, A1c/C-peptide",
    "imaging": "NA",
    "organ": "Endocrine",
    "redflags": "Adrenal crisis",
    "id": 33
  },
  {
    "name": "Addison disease (autoimmune adrenalitis)",
    "abs": "21-hydroxylase Ab",
    "patternRaw": "Variable",
    "patterns": [],
    "labs": "AM cortisol, ACTH, renin/aldosterone, electrolytes",
    "imaging": "NA",
    "organ": "Adrenal",
    "redflags": "Adrenal crisis, hyperkalemia",
    "id": 34
  },
  {
    "name": "Autoimmune hypophysitis",
    "abs": "Pituitary Abs (nonspecific)",
    "patternRaw": "Variable",
    "patterns": [],
    "labs": "Pituitary hormones panel",
    "imaging": "Pituitary MRI",
    "organ": "Pituitary",
    "redflags": "Adrenal insufficiency; mass effect",
    "id": 35
  },
  {
    "name": "Autoimmune oophoritis",
    "abs": "Steroid cell Abs",
    "patternRaw": "Variable",
    "patterns": [],
    "labs": "FSH/LH/estradiol, AMH",
    "imaging": "Pelvic US",
    "organ": "Ovary",
    "redflags": "Premature ovarian insufficiency",
    "id": 36
  },
  {
    "name": "Autoimmune orchitis",
    "abs": "Anti-sperm Abs (contextual)",
    "patternRaw": "Variable",
    "patterns": [],
    "labs": "Hormone panel; semen analysis",
    "imaging": "US if needed",
    "organ": "Testis",
    "redflags": "Infertility",
    "id": 37
  },
  {
    "name": "Celiac disease",
    "abs": "tTG IgA, EMA; DGP IgG/IgA",
    "patternRaw": "Often negative",
    "patterns": [],
    "labs": "tTG IgA + total IgA; DGP if IgA deficient",
    "imaging": "Duodenal biopsy",
    "organ": "Small intestine",
    "redflags": "Severe malabsorption; refractory celiac",
    "id": 38
  },
  {
    "name": "Autoimmune hepatitis type 1",
    "abs": "ANA, anti–smooth muscle (ASMA)",
    "patternRaw": "Homogeneous; Speckled",
    "patterns": [
      "homogeneous",
      "speckled"
    ],
    "labs": "AST/ALT, IgG, ANA/ASMA",
    "imaging": "Liver biopsy",
    "organ": "Liver",
    "redflags": "Acute liver failure, cirrhosis",
    "id": 39
  },
  {
    "name": "Autoimmune hepatitis type 2",
    "abs": "Anti-LKM1",
    "patternRaw": "Variable",
    "patterns": [],
    "labs": "AST/ALT, IgG, LKM1",
    "imaging": "Liver biopsy",
    "organ": "Liver",
    "redflags": "Fulminant hepatitis",
    "id": 40
  },
  {
    "name": "Primary biliary cholangitis (PBC)",
    "abs": "AMA-M2, anti-gp210, anti-sp100",
    "patternRaw": "Multiple nuclear dots; Centromere (subset)",
    "patterns": [
      "centromere",
      "nuclear-dots"
    ],
    "labs": "ALP, GGT, AMA",
    "imaging": "Fibroscan; biopsy if unclear",
    "organ": "Bile ducts",
    "redflags": "Cholestasis, cirrhosis, osteoporosis",
    "id": 41
  },
  {
    "name": "Primary sclerosing cholangitis (PSC)",
    "abs": "p-ANCA (nonspecific)",
    "patternRaw": "p-ANCA (often)",
    "patterns": [],
    "labs": "ALP, bilirubin, IgG4 to rule out IgG4 disease",
    "imaging": "MRCP/ERCP",
    "organ": "Bile ducts",
    "redflags": "Cholangitis, cholangiocarcinoma",
    "id": 42
  },
  {
    "name": "IgG4-related disease",
    "abs": "Elevated IgG4",
    "patternRaw": "Often negative",
    "patterns": [],
    "labs": "IgG4 level, CMP, ESR/CRP",
    "imaging": "Biopsy of affected organ",
    "organ": "Multi-organ",
    "redflags": "Obstructive organ fibrosis",
    "id": 43
  },
  {
    "name": "Inflammatory bowel disease – Crohn disease",
    "abs": "ASCA; p-ANCA (some)",
    "patternRaw": "p-ANCA negative; ASCA positive (often)",
    "patterns": [],
    "labs": "CRP/ESR; fecal calprotectin",
    "imaging": "Colonoscopy w/ biopsy; imaging",
    "organ": "GI",
    "redflags": "Strictures, fistulas",
    "id": 44
  },
  {
    "name": "Inflammatory bowel disease – Ulcerative colitis",
    "abs": "p-ANCA",
    "patternRaw": "p-ANCA positive (often)",
    "patterns": [],
    "labs": "CRP/ESR; fecal calprotectin",
    "imaging": "Colonoscopy w/ biopsy",
    "organ": "GI",
    "redflags": "Toxic megacolon, colon cancer",
    "id": 45
  },
  {
    "name": "Autoimmune pancreatitis (IgG4)",
    "abs": "IgG4",
    "patternRaw": "Often negative",
    "patterns": [],
    "labs": "IgG4, lipase, CMP",
    "imaging": "Pancreatic imaging; biopsy",
    "organ": "Pancreas",
    "redflags": "Obstructive jaundice",
    "id": 46
  },
  {
    "name": "Pernicious anemia (autoimmune gastritis)",
    "abs": "Intrinsic factor Ab, parietal cell Ab",
    "patternRaw": "Variable",
    "patterns": [],
    "labs": "B12, MMA, homocysteine, Abs",
    "imaging": "EGD/biopsy if indicated",
    "organ": "GI/Heme",
    "redflags": "Neuro deficits, severe anemia",
    "id": 47
  },
  {
    "name": "Autoimmune atrophic gastritis",
    "abs": "Parietal cell Ab, intrinsic factor Ab",
    "patternRaw": "Variable",
    "patterns": [],
    "labs": "B12, iron studies",
    "imaging": "EGD/biopsy",
    "organ": "Stomach",
    "redflags": "Gastric cancer risk",
    "id": 48
  },
  {
    "name": "Multiple sclerosis",
    "abs": "None specific",
    "patternRaw": "Negative",
    "patterns": [],
    "labs": "MRI brain/spine; CSF oligoclonal bands",
    "imaging": "MRI; CSF",
    "organ": "CNS",
    "redflags": "Vision loss, progressive disability",
    "id": 49
  },
  {
    "name": "Neuromyelitis optica spectrum disorder (NMOSD)",
    "abs": "AQP4-IgG",
    "patternRaw": "Negative",
    "patterns": [],
    "labs": "AQP4 Ab; MRI; CSF",
    "imaging": "MRI",
    "organ": "CNS",
    "redflags": "Severe optic neuritis; myelitis",
    "id": 50
  },
  {
    "name": "MOG antibody-associated disease (MOGAD)",
    "abs": "MOG-IgG",
    "patternRaw": "Negative",
    "patterns": [],
    "labs": "MOG Ab; MRI",
    "imaging": "MRI",
    "organ": "CNS",
    "redflags": "Relapsing optic neuritis",
    "id": 51
  },
  {
    "name": "Myasthenia gravis",
    "abs": "AChR Ab; MuSK Ab",
    "patternRaw": "Negative",
    "patterns": [],
    "labs": "AChR/MuSK Abs; PFTs if weakness",
    "imaging": "CT chest (thymoma)",
    "organ": "NMJ",
    "redflags": "Myasthenic crisis",
    "id": 52
  },
  {
    "name": "Guillain–Barré syndrome",
    "abs": "None specific; antiganglioside (subset)",
    "patternRaw": "Negative",
    "patterns": [],
    "labs": "CSF protein (albuminocytologic dissociation)",
    "imaging": "EMG/NCS",
    "organ": "PNS",
    "redflags": "Resp failure",
    "id": 53
  },
  {
    "name": "Chronic inflammatory demyelinating polyneuropathy (CIDP)",
    "abs": "None specific",
    "patternRaw": "Negative",
    "patterns": [],
    "labs": "EMG/NCS; CSF",
    "imaging": "NA",
    "organ": "PNS",
    "redflags": "Weakness, disability",
    "id": 54
  },
  {
    "name": "Autoimmune encephalitis (anti-NMDA etc.)",
    "abs": "NMDA-R, LGI1, CASPR2, GAD65 (context)",
    "patternRaw": "Negative",
    "patterns": [],
    "labs": "Serum/CSF antibody panel",
    "imaging": "MRI/EEG",
    "organ": "CNS",
    "redflags": "Status epilepticus, autonomic instability",
    "id": 55
  },
  {
    "name": "Stiff-person syndrome",
    "abs": "GAD65 (often)",
    "patternRaw": "Negative",
    "patterns": [],
    "labs": "GAD65 Ab; EMG",
    "imaging": "NA",
    "organ": "Neuro",
    "redflags": "Severe rigidity, falls",
    "id": 56
  },
  {
    "name": "Immune thrombocytopenia (ITP)",
    "abs": "Platelet Abs (nonspecific)",
    "patternRaw": "Variable",
    "patterns": [],
    "labs": "CBC, smear; secondary causes",
    "imaging": "NA",
    "organ": "Heme",
    "redflags": "Life-threatening bleeding",
    "id": 57
  },
  {
    "name": "Autoimmune hemolytic anemia (warm)",
    "abs": "Direct antiglobulin (Coombs) positive",
    "patternRaw": "Variable",
    "patterns": [],
    "labs": "CBC, retic, LDH, haptoglobin, DAT",
    "imaging": "NA",
    "organ": "Heme",
    "redflags": "Severe anemia, hemolysis",
    "id": 58
  },
  {
    "name": "Autoimmune hemolytic anemia (cold agglutinin)",
    "abs": "Cold agglutinins",
    "patternRaw": "Variable",
    "patterns": [],
    "labs": "CBC, DAT (C3), complement",
    "imaging": "NA",
    "organ": "Heme",
    "redflags": "Acrocyanosis; hemolysis",
    "id": 59
  },
  {
    "name": "Evans syndrome",
    "abs": "AIHA + ITP",
    "patternRaw": "Variable",
    "patterns": [],
    "labs": "CBC, DAT, platelet counts",
    "imaging": "NA",
    "organ": "Heme",
    "redflags": "Severe cytopenias",
    "id": 60
  },
  {
    "name": "Autoimmune neutropenia",
    "abs": "Neutrophil Abs (nonspecific)",
    "patternRaw": "Variable",
    "patterns": [],
    "labs": "CBC, infection workup",
    "imaging": "NA",
    "organ": "Heme",
    "redflags": "Severe infections",
    "id": 61
  },
  {
    "name": "Hemophagocytic lymphohistiocytosis (secondary/autoimmune MAS)",
    "abs": "None specific",
    "patternRaw": "Negative",
    "patterns": [],
    "labs": "Ferritin, triglycerides, fibrinogen, CBC",
    "imaging": "Bone marrow biopsy sometimes",
    "organ": "Immune dysregulation",
    "redflags": "Shock, organ failure",
    "id": 62
  },
  {
    "name": "Anti–GBM disease (Goodpasture)",
    "abs": "Anti-GBM Ab",
    "patternRaw": "Negative",
    "patterns": [],
    "labs": "Anti-GBM, UA/UPCR, creatinine",
    "imaging": "Kidney biopsy",
    "organ": "Kidney/Lung",
    "redflags": "Pulmonary hemorrhage, RPGN",
    "id": 63
  },
  {
    "name": "IgA nephropathy (often immune-mediated)",
    "abs": "None specific",
    "patternRaw": "Negative",
    "patterns": [],
    "labs": "UA/UPCR, creatinine",
    "imaging": "Kidney biopsy",
    "organ": "Kidney",
    "redflags": "Progressive CKD",
    "id": 64
  },
  {
    "name": "Membranous nephropathy (autoimmune primary)",
    "abs": "PLA2R Ab (often)",
    "patternRaw": "Negative",
    "patterns": [],
    "labs": "PLA2R Ab, UA/UPCR",
    "imaging": "Biopsy",
    "organ": "Kidney",
    "redflags": "Nephrotic syndrome complications",
    "id": 65
  },
  {
    "name": "Pemphigus vulgaris",
    "abs": "Desmoglein 3/1 Abs",
    "patternRaw": "Negative",
    "patterns": [],
    "labs": "Dsg Abs; CBC/CMP",
    "imaging": "Skin biopsy with DIF",
    "organ": "Skin/Mucosa",
    "redflags": "Sepsis, dehydration",
    "id": 66
  },
  {
    "name": "Bullous pemphigoid",
    "abs": "BP180/BP230 Abs",
    "patternRaw": "Negative",
    "patterns": [],
    "labs": "BP180/BP230",
    "imaging": "Skin biopsy with DIF",
    "organ": "Skin",
    "redflags": "Widespread blistering; infection",
    "id": 67
  },
  {
    "name": "Dermatitis herpetiformis",
    "abs": "tTG/EMA (celiac)",
    "patternRaw": "Often negative",
    "patterns": [],
    "labs": "tTG/EMA; IgA status",
    "imaging": "Skin biopsy (granular IgA)",
    "organ": "Skin",
    "redflags": "Associated celiac; malabsorption",
    "id": 68
  },
  {
    "name": "Vitiligo (autoimmune)",
    "abs": "TPO common overlap",
    "patternRaw": "Variable",
    "patterns": [],
    "labs": "TSH/TPO if symptoms",
    "imaging": "NA",
    "organ": "Skin",
    "redflags": "Associated endocrinopathies",
    "id": 69
  },
  {
    "name": "Alopecia areata",
    "abs": "Thyroid Abs overlap",
    "patternRaw": "Variable",
    "patterns": [],
    "labs": "TSH/TPO as indicated",
    "imaging": "NA",
    "organ": "Skin",
    "redflags": "Severe alopecia, psychosocial impact",
    "id": 70
  },
  {
    "name": "Lichen planus (immune-mediated)",
    "abs": "None specific",
    "patternRaw": "Variable",
    "patterns": [],
    "labs": "Hep C screen",
    "imaging": "Biopsy if unclear",
    "organ": "Skin/Mucosa",
    "redflags": "Oral lesions, SCC risk (rare)",
    "id": 71
  },
  {
    "name": "Hidradenitis suppurativa (immune dysregulation)",
    "abs": "None specific",
    "patternRaw": "Negative",
    "patterns": [],
    "labs": "CRP; metabolic screening",
    "imaging": "NA",
    "organ": "Skin",
    "redflags": "Severe scarring, depression",
    "id": 72
  },
  {
    "name": "Sarcoidosis (immune-mediated)",
    "abs": "None specific",
    "patternRaw": "Negative",
    "patterns": [],
    "labs": "ACE (limited), calcium, CBC/CMP",
    "imaging": "CXR/CT; biopsy",
    "organ": "Lung/Systemic",
    "redflags": "Cardiac/neuro sarcoid",
    "id": 73
  },
  {
    "name": "Hypersensitivity pneumonitis (immune-mediated)",
    "abs": "Precipitins (exposure)",
    "patternRaw": "Negative",
    "patterns": [],
    "labs": "IgG precipitins; CBC",
    "imaging": "HRCT; biopsy sometimes",
    "organ": "Lung",
    "redflags": "Progressive fibrosis",
    "id": 74
  },
  {
    "name": "Relapsing polychondritis",
    "abs": "None specific",
    "patternRaw": "Variable",
    "patterns": [],
    "labs": "ESR/CRP",
    "imaging": "Imaging/biopsy per site",
    "organ": "Cartilage",
    "redflags": "Airway collapse",
    "id": 75
  },
  {
    "name": "Cryoglobulinemic vasculitis (mixed)",
    "abs": "Cryoglobulins; RF",
    "patternRaw": "Variable",
    "patterns": [],
    "labs": "Cryoglobulins, C4 low, Hep C",
    "imaging": "Biopsy",
    "organ": "Vasculitis",
    "redflags": "Renal disease, neuropathy",
    "id": 76
  },
  {
    "name": "Urticarial vasculitis",
    "abs": "Anti-C1q (subset)",
    "patternRaw": "Variable",
    "patterns": [],
    "labs": "C3/C4, C1q",
    "imaging": "Skin biopsy",
    "organ": "Skin/Vessels",
    "redflags": "Systemic involvement",
    "id": 77
  },
  {
    "name": "Cogan syndrome",
    "abs": "None specific",
    "patternRaw": "Variable",
    "patterns": [],
    "labs": "ESR/CRP",
    "imaging": "Audiology; eye exam",
    "organ": "Eye/Ear",
    "redflags": "Hearing loss, aortitis",
    "id": 78
  },
  {
    "name": "Kawasaki disease",
    "abs": "None specific",
    "patternRaw": "Negative",
    "patterns": [],
    "labs": "CRP/ESR, CBC",
    "imaging": "Echo",
    "organ": "Peds vasculitis",
    "redflags": "Coronary aneurysms",
    "id": 79
  },
  {
    "name": "Kikuchi disease (necrotizing lymphadenitis)",
    "abs": "ANA sometimes",
    "patternRaw": "Variable",
    "patterns": [],
    "labs": "CBC, ANA if SLE concern",
    "imaging": "Lymph node biopsy",
    "organ": "Immune-mediated",
    "redflags": "Mimics lymphoma; SLE overlap",
    "id": 80
  },
  {
    "name": "Autoinflammatory periodic fever syndromes (FMF/TRAPS etc.)",
    "abs": "None specific",
    "patternRaw": "Negative",
    "patterns": [],
    "labs": "CRP/ESR, genetics",
    "imaging": "NA",
    "organ": "Immune dysregulation",
    "redflags": "Amyloidosis",
    "id": 81
  },
  {
    "name": "Autoimmune uveitis",
    "abs": "HLA-B27 assoc",
    "patternRaw": "Variable",
    "patterns": [],
    "labs": "ESR/CRP; targeted labs",
    "imaging": "Ophthalmology exam",
    "organ": "Eye",
    "redflags": "Vision loss",
    "id": 82
  },
  {
    "name": "Graves orbitopathy (immune-mediated)",
    "abs": "TRAb/TSI",
    "patternRaw": "Negative",
    "patterns": [],
    "labs": "Thyroid panel; TRAb",
    "imaging": "Orbit imaging if severe",
    "organ": "Eye/Thyroid",
    "redflags": "Optic neuropathy",
    "id": 83
  },
  {
    "name": "Autoimmune myocarditis",
    "abs": "Cardiac Abs (nonspecific)",
    "patternRaw": "Variable",
    "patterns": [],
    "labs": "Troponin, ESR/CRP, viral/autoimmune workup",
    "imaging": "Cardiac MRI; biopsy",
    "organ": "Heart",
    "redflags": "Arrhythmia, heart failure",
    "id": 84
  },
  {
    "name": "Scleroderma renal crisis",
    "abs": "RNA polymerase III (risk)",
    "patternRaw": "Nucleolar/centromere",
    "patterns": [
      "nucleolar",
      "centromere"
    ],
    "labs": "Creatinine, UA, BP monitoring",
    "imaging": "NA",
    "organ": "Kidney (scleroderma comp)",
    "redflags": "Malignant HTN, AKI",
    "id": 85
  },
  {
    "name": "Anti-synthetase ILD predominant",
    "abs": "PL-7/PL-12",
    "patternRaw": "Cytoplasmic",
    "patterns": [
      "cytoplasmic"
    ],
    "labs": "Myositis panel; PFTs",
    "imaging": "HRCT",
    "organ": "Lung",
    "redflags": "Rapid ILD",
    "id": 86
  },
  {
    "name": "Achalasia (immune-associated subset)",
    "abs": "None specific",
    "patternRaw": "Negative",
    "patterns": [],
    "labs": "Manometry",
    "imaging": "Barium swallow/EGD",
    "organ": "Esophagus",
    "redflags": "Severe dysphagia",
    "id": 87
  },
  {
    "name": "Autoimmune hepatitis–PBC overlap",
    "abs": "AMA + ANA/ASMA",
    "patternRaw": "Multiple nuclear dots; Speckled",
    "patterns": [
      "speckled",
      "nuclear-dots"
    ],
    "labs": "ALP, AST/ALT, IgG",
    "imaging": "Biopsy",
    "organ": "Liver",
    "redflags": "Cirrhosis",
    "id": 88
  },
  {
    "name": "Autoimmune cholangitis",
    "abs": "ANA/ASMA (AMA negative)",
    "patternRaw": "Variable",
    "patterns": [],
    "labs": "Cholestatic labs, IgG",
    "imaging": "MRCP/biopsy",
    "organ": "Bile ducts",
    "redflags": "Cholestasis",
    "id": 89
  },
  {
    "name": "Autoimmune enteropathy",
    "abs": "Anti-enterocyte Ab (rare)",
    "patternRaw": "Variable",
    "patterns": [],
    "labs": "Stool studies; immunology workup",
    "imaging": "Biopsy",
    "organ": "GI",
    "redflags": "Severe diarrhea, malnutrition",
    "id": 90
  },
  {
    "name": "Autoimmune lymphoproliferative syndrome (ALPS)",
    "abs": "None specific",
    "patternRaw": "Negative",
    "patterns": [],
    "labs": "CBC, flow cytometry (DNT cells)",
    "imaging": "Genetics",
    "organ": "Immune dysregulation",
    "redflags": "Lymphoma risk",
    "id": 91
  },
  {
    "name": "Autoimmune progesterone dermatitis",
    "abs": "None specific",
    "patternRaw": "Variable",
    "patterns": [],
    "labs": "Clinical; hormone correlation",
    "imaging": "NA",
    "organ": "Skin",
    "redflags": "Anaphylaxis-like reactions (rare)",
    "id": 92
  },
  {
    "name": "Autoimmune inner ear disease",
    "abs": "None specific",
    "patternRaw": "Variable",
    "patterns": [],
    "labs": "Audiology; ESR/CRP",
    "imaging": "NA",
    "organ": "Ear",
    "redflags": "Rapid hearing loss",
    "id": 93
  },
  {
    "name": "Autoimmune hepatitis in pregnancy (immune)",
    "abs": "ANA/ASMA",
    "patternRaw": "Variable",
    "patterns": [],
    "labs": "LFTs, IgG",
    "imaging": "Biopsy if needed",
    "organ": "Liver",
    "redflags": "Acute liver failure",
    "id": 94
  },
  {
    "name": "Autoimmune retinopathy",
    "abs": "Anti-retinal Abs",
    "patternRaw": "Variable",
    "patterns": [],
    "labs": "Ophthalmology + Ab panel",
    "imaging": "ERG",
    "organ": "Eye",
    "redflags": "Vision loss",
    "id": 95
  },
  {
    "name": "Autoimmune autonomic ganglionopathy",
    "abs": "Ganglionic AChR Ab",
    "patternRaw": "Negative",
    "patterns": [],
    "labs": "AChR ganglionic Ab",
    "imaging": "Autonomic testing",
    "organ": "Neuro",
    "redflags": "Severe dysautonomia",
    "id": 96
  },
  {
    "name": "Autoimmune thyroid eye disease (TED)",
    "abs": "TRAb",
    "patternRaw": "Negative",
    "patterns": [],
    "labs": "TSH/T4, TRAb",
    "imaging": "CT orbit",
    "organ": "Eye/Thyroid",
    "redflags": "Optic neuropathy",
    "id": 97
  },
  {
    "name": "Autoimmune hepatitis type 3 (SLA)",
    "abs": "Anti-SLA/LP",
    "patternRaw": "Variable",
    "patterns": [],
    "labs": "LFTs, IgG, SLA",
    "imaging": "Biopsy",
    "organ": "Liver",
    "redflags": "Severe hepatitis",
    "id": 98
  },
  {
    "name": "Autoimmune glomerulonephritis (lupus nephritis)",
    "abs": "dsDNA, Sm",
    "patternRaw": "Homogeneous; Speckled",
    "patterns": [
      "homogeneous",
      "speckled"
    ],
    "labs": "UA/UPCR, C3/C4, dsDNA",
    "imaging": "Renal biopsy",
    "organ": "Kidney",
    "redflags": "RPGN, nephrotic",
    "id": 99
  },
  {
    "name": "ANCA-associated crescentic GN",
    "abs": "PR3/MPO",
    "patternRaw": "Negative",
    "patterns": [],
    "labs": "UA/UPCR, ANCA",
    "imaging": "Kidney biopsy",
    "organ": "Kidney",
    "redflags": "RPGN",
    "id": 100
  }
];

// Explicit condition links supplement the historical matrix. No broad organ-group
// points, sex bonuses, global titer bonuses, or negative inference from nonselection.
// Mechanisms excerpted from the existing BHW management reference and matched by condition name.
const MECHANISMS={
  "1": "Systemic autoantibody/immune-complex disease; heterogeneous organ involvement.",
  "4": "Persistent antiphospholipid antibodies with thrombotic and/or defined obstetric clinical events.",
  "5": "Autoimmune exocrinopathy with possible systemic B-cell-driven and organ disease.",
  "6": "Autoimmune vasculopathy and fibrosis affecting skin and internal organs.",
  "7": "Autoimmune vasculopathy and fibrosis affecting skin and internal organs.",
  "8": "Anti-U1-RNP-associated overlap syndrome with SLE, systemic sclerosis, inflammatory myopathy and/or inflammatory arthritis features.",
  "9": "Autoimmune-spectrum symptoms and serology that do not meet criteria for a defined connective tissue disease.",
  "10": "Rare idiopathic inflammatory myopathy diagnosis; modern evaluation must exclude immune-mediated necrotizing myopathy, antisynthetase syndrome, inclusion body myositis, muscular dystrophy, endocrine/toxic myopathy and mimics.",
  "11": "Idiopathic inflammatory myopathy with characteristic cutaneous disease; may include ILD, dysphagia, calcinosis and malignancy association.",
  "12": "Autoantibody-defined inflammatory myopathy spectrum with interstitial lung disease, myositis, inflammatory arthritis, Raynaud phenomenon, mechanic's hands and fever.",
  "14": "Eosinophilic and ANCA-associated vasculitis with asthma, chronic rhinosinusitis and variable neuropathic, cardiac, pulmonary, skin, renal and GI disease.",
  "15": "PR3-ANCA-associated necrotizing granulomatous small-vessel vasculitis involving ENT, lung, kidney, eye, nerve and other organs.",
  "16": "Usually MPO-ANCA-associated necrotizing small-vessel vasculitis, commonly involving kidney, lung, skin and peripheral nerves without granulomatous ENT disease.",
  "17": "Necrotizing medium-vessel vasculitis causing renal, mesenteric, skin, nerve, muscle and other ischemic disease without glomerulonephritis.",
  "18": "Granulomatous large-vessel vasculitis affecting the aorta and major branches, usually in younger patients.",
  "19": "Granulomatous large-vessel vasculitis, usually affecting cranial branches and the aorta in adults older than 50.",
  "20": "Relapsing variable-vessel inflammatory disease involving oral/genital mucosa, skin, joints, eyes, veins, arteries, GI tract and nervous system.",
  "21": "Chronic autoimmune synovitis with risk of erosive joint damage and extra-articular disease.",
  "22": "Chronic autoimmune synovitis with risk of erosive joint damage and extra-articular disease.",
  "23": "Heterogeneous childhood inflammatory arthritis including oligoarticular, polyarticular, enthesitis-related, psoriatic and systemic phenotypes.",
  "24": "Chronic immune-mediated axial spondyloarthritis with radiographic sacroiliitis and risk of spinal ankylosis, hip disease, uveitis, IBD and osteoporosis.",
  "25": "Immune-mediated inflammatory disease involving peripheral joints, axial skeleton, entheses, digits, skin and nails; metabolic and cardiovascular comorbidity are common.",
  "26": "Sterile inflammatory arthritis triggered by infection, most often genitourinary or gastrointestinal; may include enthesitis, conjunctivitis/uveitis and mucocutaneous disease.",
  "28": "Systemic autoinflammatory disease on the Still-disease spectrum characterized by fever, rash, arthritis and marked inflammation; macrophage activation syndrome is a major threat.",
  "29": "Autoimmune thyroid destruction causing euthyroid autoimmunity, subclinical hypothyroidism, overt hypothyroidism or transient hashitoxicosis.",
  "30": "TSH-receptor antibody-mediated hyperthyroidism with possible thyroid eye disease, dermopathy and acropachy.",
  "31": "Autoimmune beta-cell destruction causing absolute insulin deficiency and risk of diabetic ketoacidosis.",
  "32": "AIRE-related monogenic immune dysregulation, classically involving chronic mucocutaneous candidiasis, hypoparathyroidism and adrenal insufficiency with many additional autoimmune manifestations.",
  "33": "Polyautoimmune syndrome defined by autoimmune Addison disease with autoimmune thyroid disease and/or type 1 diabetes.",
  "34": "Autoimmune adrenal cortex destruction causing cortisol and usually aldosterone deficiency.",
  "35": "Immune-mediated inflammation of the pituitary, including primary lymphocytic disease and immune-checkpoint-inhibitor-associated hypophysitis.",
  "36": "Rare autoimmune ovarian steroid-cell injury, often associated with adrenal autoimmunity and presenting as primary ovarian insufficiency.",
  "37": "Rare human autoimmune inflammatory testicular disease causing pain, atrophy, impaired spermatogenesis or hypogonadism; evidence is largely extrapolated from pathology and infertility literature.",
  "38": "Permanent gluten-triggered, HLA-associated immune-mediated enteropathy causing villous injury and variable extraintestinal disease.",
  "39": "Immune-mediated interface hepatitis usually associated with ANA and/or smooth-muscle/actin antibodies; diagnosis requires exclusion and usually liver histology.",
  "40": "Anti-LKM1 and/or anti-LC1-associated autoimmune hepatitis, typically beginning in childhood or adolescence and often more aggressive or relapse-prone.",
  "41": "Autoimmune destruction of small intrahepatic bile ducts causing chronic cholestasis, fibrosis and cirrhosis risk.",
  "42": "Chronic fibroinflammatory large- and/or small-duct cholangiopathy strongly associated with IBD and elevated risks of cholangiocarcinoma, gallbladder and colorectal cancer.",
  "43": "Systemic CD19-positive B-cell/plasmablast-driven fibroinflammatory disease affecting pancreas, biliary tract, salivary/lacrimal glands, orbit, kidney, retroperitoneum, aorta and other organs.",
  "44": "Chronic transmural immune-mediated inflammatory bowel disease affecting any GI segment, with stricturing, penetrating and perianal phenotypes.",
  "45": "Continuous mucosal immune-mediated colitis beginning in the rectum, with risks of acute severe colitis, thrombosis and colorectal neoplasia.",
  "46": "Pancreatic manifestation of IgG4-related disease, often with biliary, salivary, renal, retroperitoneal or other organ involvement.",
  "47": "Autoimmune parietal-cell loss causing corpus-predominant atrophy, hypochlorhydria, iron deficiency and intrinsic-factor-related B12 deficiency, with gastric neoplasia risk.",
  "48": "Autoimmune parietal-cell loss causing corpus-predominant atrophy, hypochlorhydria, iron deficiency and intrinsic-factor-related B12 deficiency, with gastric neoplasia risk.",
  "49": "Chronic immune-mediated CNS demyelinating and neurodegenerative disease with relapsing and progressive phenotypes.",
  "50": "Severe relapsing astrocytopathy, most commonly AQP4-IgG-mediated, causing optic neuritis, longitudinal myelitis, area-postrema and brainstem syndromes.",
  "51": "MOG-IgG-associated inflammatory demyelinating disease distinct from MS and AQP4-positive NMOSD, with optic neuritis, myelitis, ADEM and cortical encephalitis phenotypes.",
  "52": "Autoantibody-mediated neuromuscular-junction disease, most often AChR, MuSK or LRP4 associated, causing fatigable ocular, bulbar, respiratory and limb weakness.",
  "53": "Acute immune-mediated polyradiculoneuropathy with rapidly progressive weakness, areflexia and possible respiratory, bulbar and autonomic failure.",
  "54": "Immune-mediated chronic demyelinating polyradiculoneuropathy with progressive or relapsing weakness and sensory loss; overdiagnosis is common.",
  "55": "Neuronal-surface autoantibody encephalitis causing subacute psychiatric change, memory impairment, seizures, dyskinesia, catatonia, reduced consciousness and autonomic instability.",
  "56": "Rare autoimmune neurologic spectrum with axial/limb stiffness, painful stimulus-triggered spasms and exaggerated startle; may be GAD65, glycine-receptor, amphiphysin or seronegative.",
  "57": "Acquired immune platelet destruction and impaired platelet production causing isolated thrombocytopenia after exclusion of secondary causes.",
  "58": "IgG-predominant autoantibody hemolysis with splenic clearance; may be primary or secondary to autoimmune disease, lymphoid malignancy, infection or medication.",
  "59": "Clonal IgM-mediated classical-complement hemolysis and cold-induced agglutination, usually involving hepatic clearance and acrocyanosis.",
  "60": "Sequential or simultaneous autoimmune hemolytic anemia and immune thrombocytopenia, sometimes with autoimmune neutropenia; frequently secondary to immune dysregulation, SLE, malignancy or immunodeficiency.",
  "61": "Antineutrophil-antibody-associated or presumed immune neutrophil destruction, often benign and self-limited in infancy but heterogeneous in adults and secondary disease.",
  "63": "Pathogenic autoantibodies against the glomerular and alveolar basement membrane causing rapidly progressive glomerulonephritis with or without pulmonary hemorrhage.",
  "64": "Immune-complex glomerular disease driven by pathogenic galactose-deficient IgA1 pathways, causing hematuria, proteinuria and progressive CKD risk.",
  "65": "Podocyte-directed autoantibody disease, commonly PLA2R-associated, causing nephrotic syndrome, thrombosis and progressive kidney injury.",
  "66": "Desmoglein autoantibody-mediated intraepidermal blistering disease with prominent painful oral and other mucosal erosions and possible skin disease.",
  "67": "BP180/BP230 autoantibody-associated subepidermal blistering disease, usually in older adults, causing intense pruritus, urticarial plaques and tense bullae.",
  "68": "Cutaneous IgA manifestation of celiac disease causing intensely pruritic grouped papulovesicles, commonly on extensor surfaces.",
  "69": "Autoimmune melanocyte loss producing depigmented macules; disease may be stable, progressive, segmental or nonsegmental.",
  "70": "T-cell-mediated autoimmune attack on hair follicles causing patchy, total scalp or total body nonscarring hair loss, sometimes with nail disease.",
  "73": "Multisystem granulomatous immune-mediated disease, most commonly affecting lungs and lymph nodes but also eyes, skin, nerves, heart, liver and calcium metabolism.",
  "75": "Rare immune-mediated recurrent inflammation of cartilage and proteoglycan-rich structures affecting ears, nose, airway, joints, eyes, heart and vessels.",
  "76": "Immune-complex small-vessel vasculitis caused by circulating cryoglobulins, often related to hepatitis C, autoimmune disease or B-cell lymphoproliferation.",
  "77": "Leukocytoclastic small-vessel vasculitis presenting with long-lasting wheals, burning/pain and residual pigmentation; may be normo- or hypocomplementemic.",
  "78": "Rare systemic vasculitis characterized by inflammatory ocular disease—classically interstitial keratitis—and audiovestibular inflammation with possible aortitis and other systemic disease.",
  "82": "Heterogeneous immune-mediated inflammation of the iris, ciliary body, choroid, retina or vitreous, either idiopathic or associated with systemic disease.",
  "83": "TSH-receptor-antibody-associated orbital fibroinflammatory disease, usually related to Graves disease but possible in euthyroid or hypothyroid patients.",
  "84": "Immune-mediated myocardial inflammation causing chest pain, arrhythmia, heart failure or cardiogenic shock; etiology includes idiopathic, systemic autoimmune and immune-checkpoint-inhibitor disease.",
  "85": "Autoimmune vasculopathy and fibrosis affecting skin and internal organs.",
  "86": "Autoantibody-defined inflammatory myopathy spectrum with interstitial lung disease, myositis, inflammatory arthritis, Raynaud phenomenon, mechanic's hands and fever.",
  "90": "Rare severe immune-mediated small-intestinal enteropathy causing chronic diarrhea, malabsorption and weight loss; associated antibodies are supportive but not definitive.",
  "91": "Inherited or acquired Fas-pathway immune dysregulation causing chronic nonmalignant lymphadenopathy/splenomegaly, elevated double-negative T cells, autoimmune cytopenias and lymphoma risk.",
  "93": "Rare immune-mediated rapidly progressive or fluctuating sensorineural hearing loss, often bilateral and sometimes associated with vestibular symptoms or systemic autoimmunity.",
  "94": "Immune-mediated interface hepatitis usually associated with ANA and/or smooth-muscle/actin antibodies; diagnosis requires exclusion and usually liver histology.",
  "95": "Rare paraneoplastic or nonparaneoplastic retinal degeneration associated with antiretinal antibodies, photoreceptor dysfunction and progressive field/visual loss.",
  "96": "Rare antibody-mediated or seronegative autonomic neuropathy producing diffuse sympathetic, parasympathetic and enteric failure, often associated with ganglionic AChR antibodies.",
  "97": "TSH-receptor-antibody-associated orbital fibroinflammatory disease, usually related to Graves disease but possible in euthyroid or hypothyroid patients.",
  "98": "Immune-mediated interface hepatitis usually associated with ANA and/or smooth-muscle/actin antibodies; diagnosis requires exclusion and usually liver histology.",
  "99": "Immune-complex glomerulonephritis occurring in SLE; treatment depends on biopsy class, activity, chronicity and proteinuria.",
  "100": "Usually MPO-ANCA-associated necrotizing small-vessel vasculitis, commonly involving kidney, lung, skin and peripheral nerves without granulomatous ENT disease."
};
const antibodyLinks={
  dsDNA:[1,99],Sm:[1,99],RNP:[8,9,1],SSA:[5,2,1,9],SSB:[5,2,1],
  Scl70:[6],CenB:[7],CenA:[7],RNAP3:[6,85],ThTo:[7],Fibrillarin:[6],
  PMScl75:[6,10],PMScl100:[6,10],Ku:[6,10],Jo1:[12,10,86],PL7:[12,86],PL12:[12,86],
  EJ:[12,86],OJ:[12,86],KS:[12,86],SRP:[13],HMGCR:[13],Mi2:[11],TIF1G:[11],MDA5:[11],NXP2:[11],SAE1:[11],
  LA:[4],aCLG:[4],aCLM:[4],B2GP1G:[4],B2GP1M:[4],PR3:[15,100],MPO:[14,16,100],
  GBM:[63],C1q:[77,99],PLA2R:[65],THSD7A:[65],Cryo:[76],
  tTG:[38,68],tTGG:[38,68],DGP:[38],EMA:[38,68],IF:[47,48],PCA:[47,48],
  ASMA:[39,88,94],LKM1:[40],LC1:[40],SLA:[98,39],AMA:[41,88],GP210:[41],SP100:[41],
  TPO:[29],TgAb:[29],TRAb:[30,83,97],GAD65:[31],IA2:[31],ZnT8:[31],IAA:[31],OH21:[34],
  AQP4:[50],MOG:[51],AChRBind:[52],AChRBlock:[52],AChRMod:[52],MuSK:[52],LRP4:[52],GangAChR:[96],
  NMDAR:[55],LGI1:[55],CASPR2:[55],GM1:[53],GQ1b:[53],Retinal:[95],
  Dsg1:[66],Dsg3:[66],BP180:[67],BP230:[67],DAT:[58,60],ColdAgg:[59],
  CCP:[21]
};
// These findings are contextual rather than disease-specific, even if selected in
// the antibody selector. They cannot promote a condition without other evidence.
const contextualAntibodyLinks={
  RF:[21,5,76],GAD65:[56],SmRNP:[1,8],Chromatin:[1,99],Histone:[1],Ro52:[5,11,12],aCLA:[4],B2GP1A:[4],
  aPSPT:[4],atypANCA:[42,45],ASCA:[44],IgG4:[43,46],Pituitary:[35],SteroidCell:[36],
  Sperm:[37],PlateletAb:[57,60],NeutrophilAb:[61],Precipitin:[74],CardiacAb:[84],Enterocyte:[90]
};
// Specific ICAP links are not equivalent to antigen confirmation. Broader report
// terms are handled through their candidate categories and the same evidence rules.
const patternLinks={
 'AC-1':[1,39,99,23],'AC-3':[7,41],'AC-4':[1,2,5,9,11],
 'AC-5':[1,5,6,8,9,10],'AC-6':[41,11],'AC-8':[6,7,10],
 'AC-9':[6],'AC-10':[6,7,5],'AC-11':[],'AC-12':[41],'AC-13':[1],
 'AC-15':[39,38],'AC-19':[1,12,13,86],'AC-20':[12,86],'AC-21':[41,7,88],
 'AC-29':[6],'AC-31':[1,2,5],
 peripheral:[1,99]
};
const labLinks={
 c3Low:[1,76,77,99],c4Low:[1,76,77,99],wbcLow:[1,61],lymphLow:[1],neutLow:[61],
 pltLow:[1,57,60],haptoglobinLow:[58,59,60],reticHigh:[58,59,60],indirectBiliHigh:[58,59,60],
 spherocytes:[58],eosHigh:[14],ckHigh:[10,11,12,13],aldolaseHigh:[10,11,12,13],
 rbcCasts:[15,16,63,99,100],dysmorphicRbc:[15,16,63,64,99,100],urineRbc:[15,16,63,64,99,100],
 upcrHigh:[65,99],nephroticProtein:[65,99],dipProtein:[65,99],creatinineRising:[63,85,99,100],
 astHigh:[39,40,88,94,98],altHigh:[39,40,88,94,98],iggHigh:[39,40,43,88,94,98],
 alpHigh:[41,42,88,89],ggtHigh:[41,42,88,89],igg4High:[43,46],
 tshHigh:[29],ft4Low:[29,35],tshLow:[30],ft4High:[30],ft3High:[30],
 cPeptideLow:[31],glucoseHigh:[31],ketonesHigh:[31],cortisolLow:[34,35],
 acthHigh:[34],acthLow:[35],reninHigh:[34],aldosteroneLow:[34],fshHigh:[36],
 b12Low:[47,48],mmaHigh:[47,48],gastrinHigh:[47,48],pepsinogenLow:[48],
 calprotectinHigh:[44,45],lactoferrinHigh:[44,45],elastaseLow:[46],lipaseHigh:[46],
 drvvtPositive:[4],hexPhasePositive:[4],csfOcb:[49],csfProteinHigh:[53,54],
 csfPleocytosis:[55],troponinHigh:[84],aceHigh:[73],calciumHigh:[73],calcitriolHigh:[73],
 hcvPositive:[76],hbvPositive:[17],ferritinHigh:[27,28,62],fibrinogenLow:[62],triglyceridesHigh:[62]
};
// A symptom contributes only through a targeted phenotype match; generic fatigue,
// isolated pain, or an entire organ category never creates a prioritized condition.
const symptomRules=[
 [/malar|photosensitive rash/i,[1,2]],[/discoid/i,[3]],[/subacute annular|papulosquamous/i,[2]],
 [/oral ulcer|nasal ulcer|oral or nasal ulcers|nonscarring alopecia/i,[1]],
 [/blood clot|pregnancy loss|late fetal loss|stillbirth|placental insufficiency/i,[4]],
 [/dry eyes|dry mouth|parotid|salivary swelling/i,[5]],
 [/skin thickening|skin tightening|sclerodactyly/i,[6,7]],
 [/puffy fingers|raynaud|digital ulcer|gangrene/i,[6,7,8]],
 [/severe reflux|regurgitation/i,[6,7]],[/gottron|heliotrope|shawl.sign|v.sign rash/i,[11]],
 [/proximal|rising from a chair|climbing stairs|lifting arms|washing hair/i,[10,11,12,13]],
 [/mechanic.s hands/i,[12,86]],[/persistent dry cough|exertional dyspnea|desaturation/i,[12,86,73]],
 [/adult.onset asthma/i,[14]],[/chronic sinusitis|nasal crusting|epistaxis|saddle.nose/i,[14,15]],
 [/foot drop|wrist drop/i,[14,15,16]],[/hemoptysis/i,[15,16,63,100]],
 [/blood in urine|foamy urine/i,[63,64,65,99,100]],
 [/limb claudication|pulse asymmetry/i,[17,18]],[/jaw claudication|scalp tenderness/i,[19]],
 [/recurrent genital ulcer/i,[20]],[/oral ulcer|oral or nasal ulcers/i,[20]],
 [/symmetr.*small.joint|small.joint.*hand/i,[21,22]],
 [/morning stiffness/i,[21,22,23]],[/back \/ SI pain|back pain worse at rest/i,[24,25]],
 [/enthesitis|dactylitis/i,[24,25,26]],[/psoriasis/i,[25]],[/preceding.*infection/i,[26]],
 [/recurrent fever episodes/i,[27,28,62,81]],[/hyperpigmentation|salt craving/i,[34]],
 [/pituitary hormone loss/i,[35]],[/premature ovarian insufficiency/i,[36]],
 [/symptoms triggered by gluten|greasy stools|malabsorption/i,[38]],
 [/jaundice|abnormal LFT/i,[39,40,41,42,88,89,94,98]],
 [/cholestasis|pale stools|intense itching without rash/i,[41,42,88,89]],
 [/recurrent pancreatitis|painless jaundice/i,[46]],
 [/bloody diarrhea|bowel urgency/i,[44,45]],[/chronic diarrhea/i,[38,44,45,90]],
 [/glossitis|sore tongue|macrocytosis/i,[47,48]],
 [/optic neuritis|vision loss in one eye|color vision loss/i,[49,50,51]],
 [/sensory level/i,[49,50,51]],[/double vision|ptosis|weakness that worsens with use/i,[52]],
 [/rapidly ascending weakness/i,[53]],[/proprioception loss|unsteady gait/i,[54]],
 [/new psychosis|catatonia|involuntary movements|dyskinesia/i,[55]],
 [/rigidity|painful spasms/i,[56]],[/petechiae|very low platelets/i,[57,60]],
 [/jaundice.*anemia|dark urine.*anemia/i,[58,59,60]],
 [/recurrent infections.*neutropenia|severe neutropenia/i,[61]],[/painful oral blisters|severe mucositis/i,[66]],
 [/blistering rash|erosions/i,[66,67]],[/vitiligo|loss of pigment/i,[69]],[/patchy alopecia/i,[70]],
 [/lichen planus/i,[71]],[/hidradenitis/i,[72]],[/erythema nodosum/i,[73]],
 [/painful red\/swollen ear cartilage|cartilage inflammation|saddle.nose/i,[75]],
 [/palpable purpura/i,[14,15,16,76]],[/hives lasting|hives.*bruises/i,[77]],
 [/hearing loss|tinnitus|vertigo/i,[78,93]],[/swollen lymph nodes/i,[80,91]],
 [/red painful eye|uveitis|eye pain with light sensitivity/i,[20,78,82]],
 [/eye bulging|orbital pain/i,[83,97]],[/new severe hypertension/i,[85]],
 [/difficulty swallowing|food sticking/i,[87]],[/cycle.related.*rash|cyclic.*rash/i,[92]],
 [/abnormal sweating|urinary retention.*dysautonomia|orthostatic dizziness/i,[96]],
 [/reduced urine output/i,[63,85,99,100]]
];
const medicationLinks={hydralazine:[1,16],procainamide:[1],minocycline:[1,39],tnf:[1],inh:[1],ptu:[16],levamisole:[15,16],checkpoint:[29,30,35,39,84],statin:[13],interferon:[1,29]};
const pediatricOnly=new Set([23,27,79]);
const pregnancyOnly=new Set([94]);
const strongPhenotype=new Set([3,69,70,75,77,82,83,97]);
const key=item=>String(item?.key||item?.k||'');
const label=item=>String(item?.label||item||'');
function uniq(values){return [...new Set(values.filter(Boolean))]}
function hits(items,links,id){return items.filter(item=>Object.hasOwn(links,key(item))&&links[key(item)].includes(id)).map(label)}
function patternsFor(input,id){
  return ICAP.review(input.anaPatterns||[]).filter(item=>item.status==='association-reference'&&
    ((patternLinks[item.code]||[]).includes(id)||(item.candidateCodes||[]).some(c=>(patternLinks[c]||[]).includes(id))))
    .filter(item=>item.titer!==0).map(item=>item.name+' · '+(item.titer===null?'titer not reported':'1:'+item.titer));
}
function assess(input={}){
  const antibodies=input.antibodies||[],labs=input.labs||[],symptoms=(input.symptoms||[]).filter(s=>!String(s.group||'').startsWith('Historical grouped')),medications=input.medications||[];
  const findings=[];
  for(const c of MATRIX){
    const ab=uniq(hits(antibodies,antibodyLinks,c.id));
    const contextAb=uniq(hits(antibodies,contextualAntibodyLinks,c.id));
    const lab=uniq(hits(labs,labLinks,c.id));
    const symptom=uniq(symptoms.filter(s=>symptomRules.some(([re,ids])=>ids.includes(c.id)&&re.test(label(s)))).map(label));
    const pattern=uniq(patternsFor(input,c.id));
    const med=uniq(hits(medications,medicationLinks,c.id));
    const domains=[ab.length>0,lab.length>0,symptom.length>0,pattern.length>0,contextAb.length>0].filter(Boolean).length;
    // Unavailable age, pregnancy status, duration, and criteria are not invented.
    if(pediatricOnly.has(c.id)&&!symptoms.some(s=>/poor growth|failure to thrive|early.onset/i.test(label(s))))continue;
    if(pregnancyOnly.has(c.id)&&!symptoms.some(s=>/currently pregnant/i.test(label(s))))continue;
    if(c.id===22&&!symptom.some(s=>/small.joint/i.test(s)))continue;
    if(c.id===22&&(antibodies.some(a=>['RF','CCP'].includes(key(a)))))continue;
    if(c.id===4&&!ab.length&&!lab.length)continue;
    if(c.id===85&&!symptom.some(s=>/hypertension|reduced urine output/i.test(s))&&!lab.length)continue;
    if(c.id===99&&!lab.some(s=>/urine|protein|cast|creatinine/i.test(s))&&!symptom.some(s=>/urine/i.test(s)))continue;
    // A focused antibody warrants review; pattern-only links are a separate
    // reference section, not a differential. Contextual tests require corroboration.
    if(!ab.length&&!(symptom.length&&(lab.length||pattern.length||contextAb.length||symptom.length>=2||strongPhenotype.has(c.id)))&&!(lab.length>=2&&contextAb.length))continue;
    // A nonspecific symptom plus an exposure does not establish a condition.
    const tier=(ab.length&&(lab.length||symptom.length)||lab.length&&symptom.length)?'Corroborating findings':ab.length?'Antibody-associated consideration':'Phenotype-associated consideration';
    const supporting=[...ab.map(value=>({type:'Antibody',value})),...lab.map(value=>({type:'Laboratory',value})),...symptom.map(value=>({type:'Clinical',value})),...pattern.map(value=>({type:'Pattern',value})),...contextAb.map(value=>({type:'Context',value})),...med.map(value=>({type:'Exposure',value}))];
    const clarify=[];
    if(!symptom.length)clarify.push('Confirm the compatible clinical phenotype and symptom chronology.');
    if(!ab.length&&c.abs&&!/none specific/i.test(c.abs))clarify.push('Review relevant antibody testing and assay results.');
    if(c.id===4)clarify.push('Establish a qualifying clinical history and persistent criteria antibody positivity at least 12 weeks apart.');
    if(c.id===21||c.id===22)clarify.push('Confirm objective synovitis and duration; seronegative status requires actual testing.');
    if([14,15,16,63,85,99,100].includes(c.id))clarify.push('Assess current organ involvement and urgency; do not delay indicated specialty or emergency evaluation.');
    if([1,5,6,7,8,9,12,99].includes(c.id)&&input.cascade==='neg')clarify.push('Review the actual negative reflex assays, their coverage and any discordant positive antibodies; the reflex does not assess every relevant specificity.');
    if(c.id===34)clarify.push('Confirm adrenal function with appropriately timed testing and assess urgent adrenal insufficiency if symptomatic.');
    if(c.id===31)clarify.push('Distinguish autoimmune diabetes from other diabetes types; assess ketones/urgent symptoms when appropriate.');
    if(c.id===84)clarify.push('Evaluate current cardiac symptoms and objective injury; do not delay urgent assessment.');
    if(c.id===94)clarify.push('Confirm pregnancy and evaluate alternative pregnancy-related liver disease.');
    findings.push({id:c.id,condition:c.name,tier,supporting,clarify,workup:c.labs||'',imaging:c.imaging||'',organ:c.organ||'',urgency:c.redflags||'',mechanism:MECHANISMS[c.id]||'',management:'/bhw-autoimmune-management.html?c='+encodeURIComponent(c.name),_order:[tier==='Corroborating findings'?0:tier==='Antibody-associated consideration'?1:2,domains]});
  }
  // Prioritization is by type and breadth of entered evidence, not a calibrated
  // probability. Ties retain original matrix order and are not claimed distinct.
  findings.sort((a,b)=>a._order[0]-b._order[0]||b._order[1]-a._order[1]||a.id-b.id);
  const differential=findings.map(({_order,...entry})=>entry);
  const shared=new Map();
  for(const entry of differential.slice(0,8)){
    // Preserve entire clinical workup phrases, including conditional instructions.
    // Deduplicate identical phrases, not fragments that lose context.
    const value=String(entry.workup||'').trim();
    if(!value||value==='—')continue;
    const normalized=value.toLowerCase().replace(/\s+/g,' ');
    if(!shared.has(normalized))shared.set(normalized,{item:value,conditions:[]});
    shared.get(normalized).conditions.push(entry.condition);
  }
  const workup=[...shared.values()].sort((a,b)=>b.conditions.length-a.conditions.length);
  return {version:VERSION,reviewedConditions:MATRIX.length,differential,workup};
}
function plain(result){
 const d=result?.differential||[],workup=result?.workup||[];
 return ['EVIDENCE-FIRST CLINICAL DIFFERENTIAL',
  d.length?'': 'No condition has sufficient entered supporting evidence for prioritization. Review the pattern associations and enter targeted clinical findings.',
  ...d.map(x=>[x.condition+' — '+x.tier,'Supporting evidence: '+x.supporting.map(s=>s.type+': '+s.value).join('; '),x.mechanism?'Physiology: '+x.mechanism:'',x.clarify.length?'Questions/verification: '+x.clarify.join(' '):'',x.workup?'Conditional evaluation (matrix reference): '+x.workup:'',x.imaging&&x.imaging!=='—'?'Imaging/biopsy considerations: '+x.imaging:'',x.urgency?'Organ concerns to assess: '+x.urgency:''].filter(Boolean).join('\n')),
  workup.length?'Consolidated workup for clinician selection: '+workup.map(w=>w.item+' ['+w.conditions.join(', ')+']').join('; '):'',
  'Clinical prioritization is evidence-based worksheet matching, not a validated disease probability. Review the source matrix, clinical criteria, and current guidance before selecting tests or treatment.'
 ].filter(Boolean).join('\n');
}
return Object.freeze({VERSION,MODE,matrix:Object.freeze(MATRIX),assess,plain});
});
