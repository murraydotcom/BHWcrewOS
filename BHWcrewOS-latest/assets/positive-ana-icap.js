/* BHW paraphrases of ICAP's public Clinical Relevance pages; no patient data or runtime fetch. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.BHW_ICAP = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const version = 'icap-clinical-associations-2026-11-09';
  const reviewedOn = '2026-11-09';
  // [code, name, associated conditions/context, antigen targets, conditional follow-up, limitations]
  const rows = [
    [0, 'Negative', 'No positive HEp-2 IFA pattern is reported.', 'None inferred.', 'Use the clinical phenotype and the laboratory cutoff to decide whether targeted testing is still appropriate.', 'A negative ANA does not exclude every autoimmune disease.'],
    [1, 'Nuclear homogeneous', 'Systemic lupus erythematosus (SLE), drug-induced lupus, autoimmune hepatitis and juvenile idiopathic arthritis.', 'dsDNA, nucleosomes/chromatin, histones.', 'For suspected SLE consider anti-dsDNA/chromatin; for a compatible drug-induced lupus history consider anti-histone.', 'Pattern alone does not identify the antigen or establish a diagnosis.'],
    [2, 'Nuclear dense fine speckled', 'Often occurs without systemic autoimmune rheumatic disease, including in healthy people.', 'DFS70/LEDGF.', 'Confirm anti-DFS70 when relevant; investigate disease-specific antibodies if symptoms or objective findings raise clinical suspicion.', 'Do not exclude disease from AC-2 alone: reassurance requires confident pattern identification, isolated DFS70 and low clinical pretest probability. Distinguish AC-30.'],
    [3, 'Centromere', 'Limited cutaneous systemic sclerosis; less often primary biliary cholangitis (PBC) or overlap disease.', 'CENP-A, CENP-B, CENP-C.', 'Consider anti-CENP-B confirmation, particularly at low titers; correlate with Raynaud phenomenon and systemic-sclerosis features.', 'Raynaud plus AC-3 merits clinical evaluation, not an automatic diagnosis.'],
    [4, 'Nuclear fine speckled', 'Sjögren disease, SLE/cutaneous lupus, inflammatory myopathy and systemic-sclerosis/myositis overlap; also common without autoimmune disease.', 'Ro60; Mi-2, TIF1-gamma and Ku in relevant phenotypes.', 'For a Sjögren/lupus phenotype consider Ro60; for myositis/overlap consider an appropriate myositis profile.', 'Distinguish AC-31. Ro52 is not interchangeable with Ro60; a pattern does not confirm either.'],
    [5, 'Nuclear large/coarse speckled', 'SLE, mixed connective tissue disease (MCTD), systemic sclerosis, inflammatory myopathy and undifferentiated connective tissue disease.', 'Sm, U1-RNP and other nuclear RNP targets.', 'Consider Sm/U1-RNP for suspected SLE and U1-RNP for a compatible MCTD/overlap phenotype.', 'Low-titer AC-5 also occurs without systemic autoimmune rheumatic disease.'],
    [6, 'Multiple nuclear dots', 'PBC and inflammatory myopathy, including dermatomyositis.', 'Sp100, Sp140, NXP-2.', 'If cholestatic/PBC features are present consider Sp100/Sp140; if dermatomyositis is suspected consider NXP-2.', 'The clinical implications depend on the confirmed antigen and phenotype.'],
    [7, 'Few nuclear dots', 'Low disease predictive value; rare reports include SLE, systemic sclerosis, Sjögren disease and myositis/overlap.', 'p80-coilin and SMN-complex proteins.', 'Use clinical findings to guide evaluation; routine antigen-specific assays are not generally available.', 'Small-cohort/antigen-level reports do not establish a reliable pattern-specific diagnosis.'],
    [8, 'Homogeneous nucleolar', 'Systemic sclerosis and systemic-sclerosis/inflammatory-myopathy overlap.', 'Th/To, PM/Scl-75, PM/Scl-100; other nucleolar targets.', 'Consider Th/To for limited-sclerosis suspicion or PM/Scl for sclerosis/myositis overlap.', 'HEp-2000 Ro60-overexpression staining can mimic nucleolar reactivity and has different significance.'],
    [9, 'Clumpy nucleolar', 'Systemic sclerosis; confirmed fibrillarin reactivity is associated with diffuse disease and pulmonary, cardiac, muscle or GI involvement.', 'U3-RNP/fibrillarin.', 'If systemic sclerosis is suspected consider anti-fibrillarin/U3-RNP and phenotype-directed organ assessment.', 'Available confirmatory assays have sensitivity limitations. Organ risks apply to confirmed clinical/antibody context, not the pattern alone.'],
    [10, 'Punctate nucleolar', 'Systemic sclerosis, Raynaud phenomenon, Sjögren disease and reported cancer associations.', 'NOR90/hUBF and RNA polymerase I.', 'Consider NOR90; if systemic sclerosis is suspected consider RNA polymerase III testing.', 'RNA polymerase III may coexist with other polymerase reactivities; AC-10 is not a cancer diagnosis or a stand-alone cancer-screening instruction.'],
    [11, 'Smooth nuclear envelope', 'Reported in autoimmune cytopenias, autoimmune liver disease, scleroderma and other rheumatic conditions, as well as people without autoimmune disease.', 'Lamins and lamin-associated proteins.', 'Evaluate the actual cytopenia, liver or rheumatic phenotype; routine target assays are generally unavailable.', 'Associations are mainly from case reports and small cohorts.'],
    [12, 'Punctate nuclear envelope', 'PBC and other autoimmune liver or systemic rheumatic diseases.', 'gp210 and other nuclear-pore proteins.', 'If PBC is suspected consider anti-gp210 with the liver/cholestatic evaluation.', 'Other pore-antigen reports do not establish a unique pattern-to-disease relationship.'],
    [13, 'PCNA-like', 'SLE and reports in other rheumatic diseases or hepatitis C.', 'PCNA.', 'If SLE is clinically suspected consider anti-PCNA confirmation.', 'The historical claim of high SLE specificity has been challenged.'],
    [14, 'CENP-F-like', 'Reported in diverse neoplasms and inflammatory diseases, including autoimmune liver disease, Crohn disease and Sjögren disease.', 'CENP-F.', 'Correlate with the clinical history and existing screening indications; routine antigen-specific assays are generally unavailable.', 'Evidence is largely case reports/series. The pattern is uncommon even in cancer cohorts and does not diagnose cancer.'],
    [15, 'Cytoplasmic fibrillar linear', 'Autoimmune hepatitis type 1, hepatitis C and celiac disease in the appropriate antibody/isotype context.', 'Actin/F-actin and non-muscle myosin.', 'For suspected autoimmune hepatitis consider IgG smooth-muscle/F-actin confirmation and a liver evaluation.', 'F-actin assay sensitivity and IgA versus IgG distinctions matter.'],
    [16, 'Cytoplasmic fibrillar filamentous', 'Various autoimmune and non-autoimmune conditions; low predictive value for any one disease.', 'Cytokeratins, tropomyosin, tubulin and vimentin.', 'Use phenotype-directed evaluation; routine target-specific assays are generally unavailable.', 'Antigen-specific research associations must not be treated as diagnoses from AC-16.'],
    [17, 'Cytoplasmic fibrillar segmental', 'Rare pattern; antigen-specific reports include lupus/nephritis, autoimmune hepatitis and systemic sclerosis.', 'Alpha-actinin and vinculin.', 'Discuss uncertain morphology with the laboratory and investigate the organ phenotype.', 'Most antigen studies do not demonstrate direct AC-17 correlations; substrate-dependent recognition is a limitation.'],
    [18, 'Cytoplasmic discrete dots/GW body-like', 'Reported across systemic rheumatic and other conditions; a small cohort included neurologic presentations and Sjögren disease.', 'GW-body, endosomal and lysosomal-associated targets.', 'Use the neurologic, glandular or other organ findings to guide workup; routine specific assays are generally unavailable.', 'Prevalence and pattern-specific clinical significance remain incompletely established.'],
    [19, 'Cytoplasmic dense fine speckled', 'SLE, antisynthetase syndrome and inflammatory/necrotizing myopathy; ILD can be an isolated presenting feature.', 'Ribosomal P, PL-7/PL-12 and other tRNA synthetases, SRP.', 'For lupus consider ribosomal P; for myositis/ILD consider a myositis/antisynthetase profile, including SRP for suspected necrotizing myopathy.', 'HEp-2 staining can miss these antibodies; AC-19 versus AC-20 may vary with substrate and concentration.'],
    [20, 'Cytoplasmic fine speckled', 'Antisynthetase syndrome with possible ILD, myositis, arthritis, Raynaud phenomenon or mechanic hands.', 'Jo-1/histidyl-tRNA synthetase.', 'Consider anti-Jo-1 confirmation and phenotype-directed myositis/ILD evaluation.', 'AC-20 is not specific for Jo-1; negative HEp-2 IFA does not exclude Jo-1 antibodies.'],
    [21, 'Cytoplasmic reticular/AMA', 'PBC, systemic sclerosis and PBC-sclerosis or PBC-Sjögren overlap.', 'Mitochondrial targets, especially PDC-E2/M2.', 'If PBC is suspected consider AMA/M2 confirmation with liver/cholestatic evaluation.', 'Confirm antigen specificity; a reticular pattern alone is not PBC.'],
    [22, 'Polar/Golgi-like', 'Rare reports span rheumatic, hepatic, neurologic, infectious and other non-autoimmune conditions.', 'Golgi proteins, including giantin and golgins.', 'Follow the clinical phenotype; routine Golgi-target assays are generally unavailable.', 'Small series disagree about rheumatic-disease association; no single disease is established by this pattern.'],
    [23, 'Rods and rings', 'Historically associated with hepatitis C treated with pegylated interferon/ribavirin.', 'IMPDH2.', 'Review hepatitis C and treatment history when relevant.', 'Substrate-dependent; associations may change with newer HCV treatments. The pattern does not establish active infection.'],
    [24, 'Centrosome', 'Low predictive value; reports include Raynaud phenomenon, scleroderma/systemic sclerosis, SLE and rheumatoid arthritis.', 'Pericentrin, ninein and other centrosome proteins.', 'Use clinical manifestations to guide testing; routine target assays are generally unavailable.', 'Do not turn sparse antigen-level infection or malignancy reports into a diagnosis.'],
    [25, 'Spindle fibers', 'Low predictive value and no defined autoimmune disease association; HsEg5 reactivity has been reported in SLE/Sjögren disease.', 'HsEg5 and other spindle targets.', 'Use phenotype-directed evaluation; routine confirmatory assays are generally unavailable.', 'Antigen-level reports are not equivalent to a pattern-specific diagnosis.'],
    [26, 'NuMA-like', 'Seen with systemic and organ-specific autoimmune disease and also with non-autoimmune conditions, especially at low titer.', 'NuMA.', 'Correlate with clinical manifestations; routine NuMA assays are generally unavailable.', 'Rare and nonspecific; do not infer a particular rheumatic disease.'],
    [27, 'Intercellular bridge', 'Low predictive value; reports include systemic sclerosis, Raynaud phenomenon and malignancy.', 'Several midbody/intercellular-bridge targets.', 'Use the actual organ findings to guide evaluation; routine specific assays are generally unavailable.', 'Rare reports and antigen-level associations do not diagnose autoimmune disease or malignancy.'],
    [28, 'Mitotic chromosomal', 'Low predictive value; antigen-level reports include lupus, Sjögren disease, polymyalgia rheumatica and malignancy.', 'Modified histone H3 and mitotic chromosomal targets.', 'Use phenotype-directed evaluation; routine specific assays are generally unavailable.', 'Sparse antigen-level reports do not establish a pattern-specific disease.'],
    [29, 'DNA topoisomerase I-like', 'Systemic sclerosis, particularly diffuse cutaneous disease.', 'Topoisomerase I/Scl-70.', 'If systemic sclerosis is suspected consider anti-topoisomerase I confirmation and appropriate organ assessment.', 'This is a composite staining pattern; confirm laboratory identification and antibody specificity.'],
    [30, 'Nuclear fine speckled with positive mitotic chromatin', 'Common without apparent autoimmune disease, but may reflect multiple antibodies in systemic rheumatic disease.', 'May combine dsDNA, nucleosomes, Sm, U1-RNP, Ro60, La or topoisomerase I; sometimes DFS70.', 'Use phenotype-directed antigen testing rather than assigning one antigen from AC-30.', 'Not equivalent to isolated DFS70/AC-2; no combined-pattern disease probability is calculated.'],
    [31, 'Myriad discrete nuclear speckled', 'SLE and Sjögren disease through the strong Ro60 association.', 'TROVE2/Ro60 (formerly AC-4a).', 'Consider antigen-specific Ro60 testing with the clinical phenotype.', 'Keep Ro60 separate from Ro52 and AC-31 separate from plain AC-4.']
  ];
  const catalog = Object.freeze(Object.fromEntries(rows.map(([n, name, associations, antigens, followUp, limitation]) => [`AC-${n}`, Object.freeze({code:`AC-${n}`, name, associations, antigens, followUp, limitation, sourceUrl:`https://anapatterns.org/view_pattern.php?pattern=${n}`, reviewedOn, version})])));
  // Labcorp result labels are a separate input vocabulary; retain the reported name and titer.
  // Candidate ICAP categories are reference context, not an inferred subtype assignment.
  const labcorpSourceUrl = "https://www.labcorp.com/tests/340897/ana-by-ifa-reflex-to-9-biomarker-profile-dsdna-rnp-sm-ss-a-ss-b-scl-70-chromatin-jo-1-centromere-b-by-multiplex-immunoassay?letter=D";
  const labcorpGeneralUrl = "https://www.labcorp.com/tests/164947/ana-by-ifa-reflex-to-titer-and-pattern";
  const labcorpRows = [
    [
      "LC-016279",
      "Homogeneous Pattern",
      "016279",
      "20398-4",
      [
        "AC-1"
      ],
      "SLE, drug-induced lupus, autoimmune hepatitis and other connective tissue disease.",
      "dsDNA, nucleosomes/chromatin, histones.",
      "Consider dsDNA/chromatin in a lupus phenotype or histone antibodies when medication exposure is relevant.",
      ""
    ],
    [
      "LC-016295",
      "Speckled Pattern",
      "016295",
      "20401-6",
      [
        "AC-2",
        "AC-4",
        "AC-5",
        "AC-30",
        "AC-31"
      ],
      "Sjögren disease, SLE, mixed connective tissue disease, systemic sclerosis and inflammatory myopathy; some speckled patterns occur without systemic autoimmune disease.",
      "Ro60/La, Sm, U1-RNP, and other nuclear antigens; DFS70 is relevant only if the appropriate morphology or specific antibody is identified.",
      "Use the symptoms, ENA findings and reported morphology to select relevant antibody confirmation. Consider DFS70 confirmation if the laboratory describes a dense fine speckled pattern.",
      "Broad nuclear speckled wording does not specify an ICAP subtype."
    ],
    [
      "LC-016287",
      "Nucleolar Pattern",
      "016287",
      "20399-2",
      [
        "AC-8",
        "AC-9",
        "AC-10"
      ],
      "Systemic sclerosis, sclerosis/myositis overlap, and other rheumatic disease including Sjögren disease.",
      "Th/To, PM/Scl, fibrillarin/U3-RNP, NOR90 and RNA polymerase-associated targets depending on morphology.",
      "Review Raynaud, skin, swallowing, muscle and pulmonary findings; consider targeted systemic-sclerosis or overlap antibodies.",
      "Nucleolar subtype is not reported; do not assume homogeneous, clumpy or punctate morphology."
    ],
    [
      "LC-016303",
      "Centromere Pattern",
      "016303",
      "5077-3",
      [
        "AC-3"
      ],
      "Limited cutaneous systemic sclerosis; PBC and overlap disease in appropriate clinical settings.",
      "CENP-A/B/C.",
      "Correlate with Raynaud and other sclerosis features; confirm anti-centromere specificity when indicated.",
      ""
    ],
    [
      "LC-016264",
      "Spindle Apparatus Pattern",
      "016264",
      "53003-0",
      [
        "AC-25",
        "AC-26"
      ],
      "Spindle-associated staining has limited disease specificity; reports include SLE, Sjögren disease and other autoimmune or non-autoimmune conditions.",
      "Mitotic spindle-associated proteins, potentially HsEg5 or NuMA, depending on morphology.",
      "Review the actual organ phenotype and antibody profile; clarification of the spindle morphology can narrow antigen context.",
      "Broad spindle apparatus wording is not sufficient to assign an exact ICAP subtype."
    ],
    [
      "LC-016265",
      "Nuclear Membrane Pattern",
      "016265",
      "54006-2",
      [
        "AC-11",
        "AC-12"
      ],
      "Autoimmune liver disease including PBC, systemic rheumatic conditions and autoimmune cytopenias.",
      "Nuclear envelope lamins or nuclear pore proteins such as gp210, depending on morphology.",
      "Review ALP/GGT and hepatic features; consider AMA or gp210 in a cholestatic/PBC phenotype, and assess rheumatic or hematologic findings.",
      "Smooth versus punctate nuclear envelope morphology is not specified."
    ],
    [
      "LC-016266",
      "Midbody Pattern",
      "016266",
      "54155-7",
      [
        "AC-27"
      ],
      "Uncommon intercellular bridge staining; reports include Raynaud and systemic sclerosis, with low disease predictive value.",
      "Midbody/intercellular bridge-associated proteins.",
      "Correlate with objective vascular and other organ findings and available antigen-specific results.",
      ""
    ],
    [
      "LC-016267",
      "Nuclear Dot Pattern",
      "016267",
      "53998-1",
      [
        "AC-6",
        "AC-7"
      ],
      "Multiple-dot morphology may be associated with PBC or inflammatory myopathy; few-dot morphology has lower disease predictive value.",
      "Sp100/Sp140, NXP-2 or p80-coilin/SMN depending on dot morphology.",
      "Consider cholestatic liver evaluation and Sp100 if appropriate; consider a myositis-specific profile when the clinical findings suggest myositis.",
      "Number and distribution of nuclear dots are not specified."
    ],
    [
      "LC-016268",
      "PCNA Pattern",
      "016268",
      "53006-3",
      [
        "AC-13"
      ],
      "Reported in SLE and other rheumatic or infectious contexts.",
      "Proliferating cell nuclear antigen (PCNA).",
      "Review lupus-related symptoms, disease-specific antibodies and objective organ findings; consider antigen confirmation if useful.",
      ""
    ],
    [
      "LC-016269",
      "Centriole Pattern",
      "016269",
      "53993-2",
      [
        "AC-24"
      ],
      "Low-specificity centrosomal staining; reported with Raynaud, systemic sclerosis, SLE and RA.",
      "Centrosomal proteins including pericentrin and ninein.",
      "Correlate with vascular, joint and systemic findings; routine antigen-specific confirmation is generally unavailable.",
      ""
    ],
    [
      "peripheral",
      "Peripheral / rim nuclear pattern",
      "",
      "",
      [],
      "Labcorp describes peripheral/rim staining in association with native DNA and deoxynucleoprotein reactivity, including SLE.",
      "DNA and chromatin-related targets; rim wording may also require clarification of nuclear envelope morphology.",
      "Review dsDNA, chromatin, complement, urine and renal findings when lupus is clinically suspected.",
      "Do not substitute an exact AC code for the reported rim wording."
    ],
    [
      "cytoplasmic-unspecified",
      "Cytoplasmic pattern — subtype not reported",
      "",
      "",
      [
        "AC-15",
        "AC-16",
        "AC-17",
        "AC-18",
        "AC-19",
        "AC-20",
        "AC-21",
        "AC-22",
        "AC-23"
      ],
      "Potential disease context depends on cytoplasmic morphology: inflammatory myopathy/antisynthetase syndrome, autoimmune liver disease, lupus-associated reactivity or other conditions.",
      "Actin, mitochondrial antigens, tRNA synthetases, ribosomal P and other cytoplasmic targets depending on subtype.",
      "Review muscle weakness, pulmonary symptoms and liver findings; choose targeted antibody testing from the phenotype and clarify morphology if necessary.",
      "Cytoplasmic staining alone does not identify the subtype or antigen."
    ]
  ];
  const labcorpCatalog = Object.freeze(Object.fromEntries(labcorpRows.map(([code,name,resultCode,loinc,candidateCodes,associations,antigens,followUp,limitation]) => [code,Object.freeze({
    code,name,resultCode,loinc,candidateCodes:Object.freeze(candidateCodes),associations,antigens,followUp,limitation:limitation || 'Use the reported morphology and relevant antigen findings together.',
    sourceUrl:code==='peripheral'?labcorpGeneralUrl:labcorpSourceUrl, sourceLabel:'Labcorp source', reviewedOn:'2026-12-01',version:'labcorp-ana-wording-2026-12-01'
  })])));
  function review(patterns) {
    return (patterns || []).map(p => {
      const code = p.code || p.k || '';
      const entry = Object.hasOwn(catalog,code) ? catalog[code] : Object.hasOwn(labcorpCatalog,code) ? labcorpCatalog[code] : null;
      const titer = p.titer === null || p.titer === undefined || p.titer === '' ? null : Number(p.titer);
      if (!entry) return {code, titer, status:'unmapped', limitation:'Pattern subtype is unknown or unmapped. Clarify the laboratory report; no disease association was inferred.'};
      if (code === 'AC-0' && titer > 0) return {code, titer, status:'conflicting-result', limitation:'A negative pattern with a positive endpoint titer is conflicting. Verify the laboratory report before interpreting it.'};
      if (code !== 'AC-0' && titer === 0) return {code, titer, status:'conflicting-result', limitation:'A positive pattern with a below-cutoff titer is conflicting. Verify the laboratory report before using disease associations.'};
      return {...entry, titer, status:code === 'AC-0' ? 'negative' : 'association-reference'};
    });
  }
  function context(items) {
    return items.flatMap(item => item.sourceUrl && item.sourceLabel === 'Labcorp source' ? [
      `Labcorp ${item.code} (${item.name}): ${item.associations}`,
      `Labcorp ${item.code} antigen context: ${item.antigens} ${item.candidateCodes.length ? 'Related ICAP categories (not a subtype assignment): '+item.candidateCodes.join(', ')+'. ' : ''}Clinical next step: ${item.followUp}`,
      `Labcorp ${item.code} morphology context: ${item.limitation}`
    ] : item.sourceUrl ? [
      `ICAP ${item.code}: ${item.associations}`,
      `ICAP ${item.code} antigen context: ${item.antigens} Conditional next step: ${item.followUp}`,
      `ICAP ${item.code} limitation: ${item.limitation}`
    ] : [`ICAP ${item.code || 'unreported'}: ${item.limitation}`]);
  }
  function references(items) {
    const references = items.filter(item => item.sourceUrl).flatMap(item => {
      const icapReference = entry => ({title:`ICAP ${entry.code} — ${entry.name}`, author:'International Consensus on ANA Patterns', year:'', pages:entry.code, role:`Clinical associations and conditional confirmatory testing; reviewed ${reviewedOn}; ${version}`, url:entry.sourceUrl});
      if(item.sourceLabel!=='Labcorp source') return [icapReference(item)];
      return [{title:item.sourceUrl===labcorpGeneralUrl?'Labcorp ANA titer and pattern (164947)':'Labcorp ANA reflex pattern terminology (340897)',author:'Labcorp',year:'',pages:'FANA staining patterns',role:'Report terminology and reflex result codes; reviewed 2026-12-01',url:item.sourceUrl},...item.candidateCodes.map(code=>icapReference(catalog[code]))];
    });
    return [...new Map(references.map(item=>[item.url,item])).values()];
  }
  return Object.freeze({version, reviewedOn, catalog, labcorpCatalog, review, context, references});
});
