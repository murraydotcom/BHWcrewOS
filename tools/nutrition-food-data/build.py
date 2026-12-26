#!/usr/bin/env python3
"""Builds BHWcrewOS-latest/provider/nutrition-food-data.mjs.

Meal nutrition is added up from USDA National Nutrient Database SR28 values (ABBREV.txt, per 100 g).
The database file is not kept in this repository. Usage:
    python3 build.py /path/to/ABBREV.txt
Edit FOODS or MEALS here, then run it again. Do not edit the generated file by hand.
"""
import json, sys, pathlib

# key: (SR28 number, avoid tags)
# Avoid tags are what the plan checks against the patient's allergies, sensitivities, practices and conditions.
F = {
 'egg':('01129','egg animal'), 'eggwhite':('01124','egg animal'), 'greekyog':('01256','dairy milk animal'),
 'yogurt':('01117','dairy milk animal'), 'cottage':('01016','dairy milk animal'), 'cheddar':('01009','dairy animal'),
 'milk1':('01082','dairy milk animal'), 'soymilk':('16139','soy'), 'oats':('08121','oat'), 'grits':('08091','corn'),
 'creamrice':('08101',''), 'farina':('08113','gluten wheat'), 'chicken':('05064','poultry meat animal'),
 'thigh':('05098','poultry meat animal'), 'turkeyg':('05306','poultry meat animal'), 'turkeyb':('05711','poultry meat animal'),
 'salmon':('15237','fish animal'), 'salmoncan':('15181','fish animal'), 'sardine':('15088','fish animal'), 'cod':('15016','fish animal'),
 'tuna':('15184','fish animal'), 'trout':('15241','fish animal'), 'shrimp':('15271','shellfish animal'), 'tilapia':('15262','fish animal'),
 'beef':('13456','beef redmeat meat animal'), 'pork':('10061','pork redmeat meat animal'), 'tofu':('16426','soy'), 'edamame':('11212','soy legume'),
 'lentils':('16070','legume'), 'blackbeans':('16015','legume'), 'bep':('16063','legume'), 'kidneybeans':('16033','legume'),
 'chickpeas':('16057','legume'), 'whitebeans':('16051','legume'), 'hummus':('16137','legume sesame garlic'),
 'rice':('20045','rice'), 'brownrice':('20037','rice'), 'quinoa':('20137',''), 'bulgur':('20013','gluten wheat'), 'wwpasta':('20125','gluten wheat'),
 'pasta':('20121','gluten wheat'), 'wwbread':('18075','gluten wheat'), 'whitebread':('18029','gluten wheat'), 'corntort':('18363','corn'),
 'chapati':('28285','gluten wheat'), 'sweetpotato':('11508',''), 'potato':('11365','nightshade'), 'plantain':('09278',''),
 'spinach':('11458',''), 'collards':('11162',''), 'kale':('11234',''), 'cabbage':('11110','cruciferous'), 'broccoli':('11091','cruciferous'),
 'cauliflower':('11136','cruciferous'), 'greenbeans':('11053',''), 'carrots':('11125',''), 'carrotsraw':('11124','raw'), 'okra':('11279',''),
 'zucchini':('11478',''), 'butternut':('11486',''), 'redpepper':('11823','nightshade'), 'tomcan':('11885','nightshade tomato'),
 'tomato':('11529','nightshade tomato raw'), 'cucumber':('11206','raw'), 'romaine':('11251','raw'), 'onion':('11282','onion'), 'peas':('11313','legume'),
 'corn':('11168','corn'), 'blueberries':('09050',''), 'strawberries':('09316','strawberry'), 'raspberries':('09302',''), 'banana':('09040',''),
 'apple':('09003',''), 'applesauce':('09019',''), 'orange':('09202','citrus'), 'kiwi':('09148','kiwi'), 'pear':('09252',''), 'grapes':('09132',''),
 'prunes':('09291',''), 'pineapple':('09266','pineapple'), 'peach':('09236',''), 'mango':('09176',''), 'avocado':('09037','avocado'), 'oliveoil':('04053',''),
 'pb':('16398','peanut legume'), 'almondbutter':('12195','treenut'), 'almonds':('12061','treenut'), 'walnuts':('12155','treenut'),
 'pumpkinseeds':('12014','seed'), 'chia':('12006','seed'), 'flax':('12220','seed'), 'coconutmilk':('12118','coconut'),
 'broth':('06970','poultry animal'), 'crackers':('18429','gluten wheat'), 'popcorn':('19034','corn'), 'ricecake':('19052','rice'),
 'lemon':('09152','citrus'),
}
# EPA + DHA, grams per 100 g. The per-food table in SR28's short file has no fatty-acid split, so these follow the Food Serving Guide's own 3 oz amounts.
# Calcium in tofu depends on how it was set, so meals use the same figure as the food table (about 250 mg per 1/2 cup), not SR28's higher one.
CALCIUM = {'tofu':200}
EPADHA = {'salmon':1.9,'salmoncan':1.1,'sardine':1.2,'cod':.16,'tuna':.22,'trout':.95,'shrimp':.25,'tilapia':.13}

# id, slots, name, ingredients [(food, grams, words shown to the patient)], minutes, tags
# tags: soft, plain, assembly, warm, cold, crunchy, mixed, smelly, spicy, budget, freezer; cuisines: southern caribbean westafrican latin southasian mediterranean eastasian american
M = [
 ('eggs_greens','B','Eggs with soft greens and toast',[('egg',100,'2 eggs'),('spinach',90,'½ cup cooked spinach'),('oliveoil',5,'1 tsp olive oil'),('wwbread',32,'1 slice whole-grain toast')],10,'warm mixed budget american mediterranean'),
 ('eggs_plain','B','Soft scrambled eggs, toast and applesauce',[('egg',100,'2 eggs'),('whitebread',35,'1 slice toast'),('applesauce',122,'½ cup unsweetened applesauce')],10,'warm soft plain budget american'),
 ('yogurt_bowl','B S','Greek yogurt bowl with berries and pumpkin seeds',[('greekyog',170,'¾ cup plain Greek yogurt'),('blueberries',74,'½ cup blueberries'),('pumpkinseeds',14,'2 Tbsp pumpkin seeds')],5,'cold assembly crunchy american mediterranean'),
 ('turkey_hash','B D','Turkey and sweet potato hash',[('turkeyg',85,'3 oz cooked ground turkey'),('sweetpotato',100,'½ cup cooked sweet potato'),('redpepper',68,'½ cup cooked red pepper'),('oliveoil',5,'1 tsp olive oil')],15,'warm mixed freezer southern american'),
 ('oats_pb','B','Oatmeal with peanut butter and banana',[('oats',234,'1 cup cooked oatmeal'),('pb',16,'1 Tbsp peanut butter'),('banana',59,'½ banana'),('flax',7,'1 Tbsp ground flaxseed')],7,'warm soft budget american'),
 ('oats_seeds','B','Oatmeal with pumpkin seeds and berries',[('oats',234,'1 cup cooked oatmeal'),('pumpkinseeds',28,'¼ cup pumpkin seeds'),('blueberries',74,'½ cup blueberries')],7,'warm american budget'),
 ('tofu_scramble','B D','Tofu scramble with zucchini and warm tortillas',[('tofu',126,'½ cup firm tofu'),('zucchini',90,'½ cup cooked zucchini'),('redpepper',34,'¼ cup red pepper'),('corntort',48,'2 small corn tortillas'),('oliveoil',5,'1 tsp olive oil')],12,'warm mixed budget latin american'),
 ('grits_eggs','B','Grits with eggs and sautéed peppers',[('grits',185,'¾ cup cooked grits'),('egg',100,'2 eggs'),('redpepper',68,'½ cup cooked red pepper'),('oliveoil',5,'1 tsp olive oil')],15,'warm soft budget southern'),
 ('salmon_patty','B L D','Salmon patties with grits and peaches',[('salmoncan',85,'3 oz canned salmon'),('egg',25,'½ egg to bind'),('grits',185,'¾ cup cooked grits'),('peach',120,'1 small peach, fresh or canned in juice'),('oliveoil',5,'1 tsp olive oil')],20,'warm soft smelly budget southern'),
 ('cream_rice','B','Cream of rice with almond butter and strawberries',[('creamrice',244,'1 cup cooked cream of rice'),('almondbutter',16,'1 Tbsp almond butter'),('strawberries',76,'½ cup strawberries')],7,'warm soft american'),
 ('kidney_eggwhite','B','Egg-white and red pepper toast with blueberries',[('eggwhite',99,'3 egg whites'),('redpepper',34,'¼ cup cooked red pepper'),('whitebread',35,'1 slice white or sourdough toast'),('oliveoil',5,'1 tsp olive oil'),('blueberries',74,'½ cup blueberries')],10,'warm american'),
 ('cottage_fruit','B S','Cottage cheese with pineapple and walnuts',[('cottage',113,'½ cup cottage cheese'),('pineapple',83,'½ cup pineapple'),('walnuts',14,'2 Tbsp walnuts')],4,'cold assembly american'),
 ('pbtoast_egg','B','Peanut butter toast with a boiled egg',[('wwbread',32,'1 slice whole-grain toast'),('pb',16,'1 Tbsp peanut butter'),('egg',50,'1 boiled egg')],5,'assembly budget american'),
 ('soy_smoothie','B S','Berry soy smoothie',[('soymilk',243,'1 cup fortified soy milk'),('strawberries',150,'1 cup frozen strawberries'),('almondbutter',16,'1 Tbsp almond butter'),('flax',7,'1 Tbsp ground flaxseed')],5,'cold soft assembly american'),
 ('plantain_eggs','B L','Eggs with plantain and soft cabbage',[('egg',100,'2 eggs'),('plantain',77,'½ cup cooked plantain'),('cabbage',75,'½ cup cooked cabbage'),('oliveoil',5,'1 tsp olive oil')],15,'warm caribbean westafrican latin budget'),
 ('upma','B L','Semolina upma with peas and carrots',[('farina',233,'1 cup cooked semolina'),('peas',40,'¼ cup green peas'),('carrots',39,'¼ cup carrots'),('oliveoil',5,'1 tsp oil with mustard seed and curry leaf')],15,'warm soft budget southasian'),
 ('chapati_egg','B','Chapati roll with egg and peppers',[('chapati',46,'1 whole-wheat chapati'),('egg',100,'2 eggs'),('redpepper',34,'¼ cup red pepper'),('oliveoil',5,'1 tsp oil')],10,'warm budget southasian'),
 ('chapati_tofu','B L','Chapati roll with spiced tofu and peppers',[('chapati',46,'1 whole-wheat chapati'),('tofu',84,'⅓ cup firm tofu, crumbled'),('redpepper',34,'¼ cup cooked red pepper'),('oliveoil',5,'1 tsp oil with cumin and turmeric')],12,'warm budget southasian'),

 ('chicken_rice','L D','Chicken, rice and soft carrots',[('chicken',113,'4 oz baked chicken breast'),('rice',118,'¾ cup cooked rice'),('carrots',78,'½ cup cooked carrots'),('oliveoil',5,'1 tsp olive oil')],15,'warm soft plain freezer budget american'),
 ('lentil_soup','L D','Lentil soup with spinach and lemon',[('lentils',149,'¾ cup cooked lentils'),('spinach',90,'½ cup cooked spinach'),('carrots',39,'¼ cup carrots'),('oliveoil',5,'1 tsp olive oil'),('lemon',15,'1 Tbsp lemon juice')],20,'warm soft mixed budget freezer mediterranean southasian'),
 ('tuna_beans','L','Tuna and white bean salad',[('tuna',85,'3 oz light tuna, drained'),('whitebeans',87,'⅓ cup white beans, rinsed'),('romaine',94,'2 cups romaine'),('oliveoil',9,'2 tsp olive oil'),('lemon',15,'1 Tbsp lemon juice')],8,'cold assembly crunchy smelly budget mediterranean'),
 ('turkey_sandwich','L','Roast turkey sandwich with fruit',[('turkeyb',85,'3 oz home-roasted turkey breast'),('wwbread',64,'2 slices whole-grain bread'),('romaine',24,'½ cup lettuce'),('apple',182,'1 medium apple')],6,'cold assembly crunchy budget american'),
 ('bep_collards','L D','Black-eyed peas, collards and rice',[('bep',128,'¾ cup black-eyed peas'),('collards',130,'⅔ cup cooked collards'),('brownrice',98,'½ cup brown rice'),('oliveoil',9,'2 tsp olive oil')],20,'warm mixed budget freezer southern westafrican'),
 ('chicken_collards','L D','Baked chicken, collards and sweet potato',[('thigh',113,'4 oz baked chicken thigh, no skin'),('collards',130,'⅔ cup cooked collards'),('sweetpotato',114,'1 medium sweet potato'),('oliveoil',5,'1 tsp olive oil')],35,'warm freezer budget southern'),
 ('salmon_quinoa','L D','Salmon, quinoa and green beans',[('salmon',113,'4 oz baked salmon'),('quinoa',92,'½ cup cooked quinoa'),('greenbeans',125,'1 cup green beans'),('oliveoil',5,'1 tsp olive oil')],20,'warm smelly mediterranean american'),
 ('salmon_rice','L D','Salmon with rice and soft green beans',[('salmon',85,'3 oz baked salmon'),('rice',118,'¾ cup cooked rice'),('greenbeans',63,'½ cup soft green beans'),('oliveoil',5,'1 tsp olive oil')],20,'warm soft smelly american eastasian'),
 ('red_beans_rice','L D','Red beans and rice with turkey',[('kidneybeans',89,'½ cup kidney beans'),('rice',118,'¾ cup cooked rice'),('turkeyg',56,'2 oz ground turkey'),('redpepper',34,'¼ cup red pepper'),('oliveoil',5,'1 tsp olive oil')],25,'warm mixed budget freezer southern caribbean'),
 ('cod_cabbage','L D','Baked cod, rice, cabbage and red pepper',[('cod',113,'4 oz baked cod'),('rice',118,'¾ cup cooked rice'),('cabbage',75,'½ cup cooked cabbage'),('redpepper',34,'¼ cup red pepper'),('oliveoil',9,'2 tsp olive oil')],20,'warm soft smelly caribbean southern'),
 ('jollof','L D','Jollof-style rice with chicken',[('thigh',113,'4 oz chicken thigh, no skin'),('rice',158,'1 cup cooked rice'),('tomcan',60,'¼ cup tomatoes'),('redpepper',34,'¼ cup red pepper'),('onion',20,'2 Tbsp onion'),('oliveoil',5,'1 tsp oil')],35,'warm mixed spicy freezer westafrican'),
 ('shrimp_okra','L D','Shrimp and okra stew over rice',[('shrimp',113,'4 oz shrimp'),('okra',80,'½ cup okra'),('tomcan',60,'¼ cup tomatoes'),('rice',118,'¾ cup cooked rice'),('oliveoil',5,'1 tsp oil')],20,'warm mixed smelly southern westafrican caribbean'),
 ('beef_broccoli','L D','Beef and broccoli with rice',[('beef',85,'3 oz lean sirloin'),('broccoli',156,'1 cup cooked broccoli'),('rice',118,'¾ cup cooked rice'),('oliveoil',5,'1 tsp oil')],15,'warm mixed smelly eastasian american'),
 ('beef_potato','L D','Lean beef, potatoes and green beans',[('beef',85,'3 oz lean sirloin, cut small'),('potato',136,'1 medium boiled potato'),('greenbeans',63,'½ cup green beans'),('oliveoil',5,'1 tsp olive oil')],25,'warm plain american southern'),
 ('turkey_chili','L D','Turkey and black bean chili',[('turkeyg',85,'3 oz ground turkey'),('blackbeans',86,'½ cup black beans'),('tomcan',120,'½ cup tomatoes'),('onion',20,'2 Tbsp onion'),('oliveoil',5,'1 tsp oil')],25,'warm mixed spicy budget freezer latin american'),
 ('chickpea_curry','L D','Chickpea and spinach curry with rice',[('chickpeas',123,'¾ cup chickpeas'),('spinach',60,'⅓ cup cooked spinach'),('tomcan',60,'¼ cup tomatoes'),('coconutmilk',30,'2 Tbsp coconut milk'),('rice',118,'¾ cup cooked rice')],20,'warm mixed spicy budget freezer southasian'),
 ('dal_small','L D','Small bowl of dal with rice and cabbage',[('lentils',99,'½ cup cooked dal'),('rice',118,'¾ cup cooked rice'),('cabbage',75,'½ cup cabbage, cooked with cumin'),('oliveoil',9,'2 tsp oil')],25,'warm soft mixed budget freezer southasian'),
 ('chapati_cauli','L D','Chapati with cauliflower and pea sabzi',[('chapati',92,'2 whole-wheat chapatis'),('cauliflower',93,'¾ cup cooked cauliflower'),('peas',40,'¼ cup green peas'),('oliveoil',9,'2 tsp oil')],25,'warm mixed budget southasian'),
 ('tofu_rice','L D','Tofu, cabbage and red pepper with rice',[('tofu',126,'½ cup firm tofu'),('cabbage',113,'¾ cup cooked cabbage'),('redpepper',34,'¼ cup red pepper'),('rice',118,'¾ cup cooked rice'),('oliveoil',9,'2 tsp oil')],15,'warm mixed budget eastasian'),
 ('tofu_broccoli','L D','Tofu and broccoli stir-fry with rice',[('tofu',168,'⅔ cup firm tofu'),('broccoli',117,'¾ cup cooked broccoli'),('redpepper',34,'¼ cup red pepper'),('brownrice',98,'½ cup brown rice'),('oliveoil',9,'2 tsp oil')],15,'warm mixed smelly budget eastasian'),
 ('chicken_bulgur','L D','Chicken plate with bulgur, cucumber and hummus',[('chicken',85,'3 oz chicken'),('bulgur',137,'¾ cup cooked bulgur'),('cucumber',60,'½ cup cucumber'),('hummus',30,'2 Tbsp hummus'),('oliveoil',5,'1 tsp olive oil')],10,'cold assembly crunchy mediterranean'),
 ('pasta_turkey','L D','Pasta with turkey meat sauce and zucchini',[('wwpasta',140,'1 cup cooked whole-grain pasta'),('turkeyg',85,'3 oz ground turkey'),('tomcan',120,'½ cup tomatoes'),('zucchini',90,'½ cup zucchini'),('oliveoil',5,'1 tsp olive oil')],20,'warm mixed budget freezer mediterranean american'),
 ('kidney_pasta','L D','Olive oil pasta with chicken and peppers',[('pasta',140,'1 cup cooked pasta'),('chicken',56,'2 oz chicken'),('redpepper',68,'½ cup cooked red pepper'),('greenbeans',63,'½ cup green beans'),('oliveoil',14,'1 Tbsp olive oil')],15,'warm mixed mediterranean american'),
 ('kidney_pasta_veg','L D','Olive oil pasta with peppers and green beans',[('pasta',140,'1 cup cooked pasta'),('redpepper',68,'½ cup cooked red pepper'),('greenbeans',63,'½ cup green beans'),('oliveoil',14,'1 Tbsp olive oil')],15,'warm mixed budget mediterranean american'),
 ('chicken_soup','L D','Soft chicken and rice soup',[('chicken',85,'3 oz shredded chicken'),('rice',105,'⅔ cup cooked rice'),('carrots',78,'½ cup soft carrots'),('broth',240,'1 cup low-sodium broth'),('oliveoil',5,'1 tsp olive oil')],15,'warm soft plain budget freezer american southern'),
 ('chicken_tacos','L D','Chicken tacos with avocado',[('chicken',85,'3 oz shredded chicken'),('corntort',72,'3 small corn tortillas'),('avocado',50,'⅓ avocado'),('romaine',24,'½ cup lettuce')],8,'assembly crunchy latin budget'),
 ('bean_tacos','L D','Black bean tacos with cabbage and avocado',[('blackbeans',129,'¾ cup black beans'),('corntort',72,'3 small corn tortillas'),('cabbage',38,'¼ cup soft cabbage'),('avocado',50,'⅓ avocado')],10,'assembly mixed latin budget'),
 ('sardine_toast','L','Sardine toast with tomato',[('sardine',85,'1 can sardines, drained'),('wwbread',64,'2 slices whole-grain toast'),('tomato',60,'3 slices tomato')],5,'assembly smelly budget mediterranean caribbean'),
 ('egg_fried_rice','L D','Egg fried rice with peas and carrots',[('egg',100,'2 eggs'),('rice',158,'1 cup cooked rice'),('peas',40,'¼ cup peas'),('carrots',39,'¼ cup carrots'),('oliveoil',5,'1 tsp oil')],10,'warm soft mixed budget eastasian'),
 ('trout_potato','L D','Trout, potatoes and green beans',[('trout',113,'4 oz baked trout'),('potato',136,'1 medium boiled potato'),('greenbeans',63,'½ cup green beans'),('oliveoil',5,'1 tsp olive oil')],25,'warm smelly american'),
 ('pork_cabbage','L D','Pork tenderloin, cabbage and sweet potato',[('pork',85,'3 oz pork tenderloin'),('cabbage',113,'¾ cup cooked cabbage'),('sweetpotato',114,'1 medium sweet potato'),('oliveoil',5,'1 tsp olive oil')],25,'warm southern american'),
 ('turkey_patty_rice','L D','Turkey patty, rice and cucumber',[('turkeyg',70,'2½ oz turkey patty'),('rice',118,'¾ cup cooked rice'),('cucumber',104,'1 cup cucumber'),('oliveoil',9,'2 tsp olive oil')],15,'warm budget american'),
 ('butternut_soup','L D','Butternut and white bean soup with toast',[('butternut',205,'1 cup butternut squash'),('whitebeans',87,'⅓ cup white beans'),('oliveoil',9,'2 tsp olive oil'),('wwbread',32,'1 slice whole-grain toast')],20,'warm soft budget freezer american mediterranean'),

 ('yogurt_berries','S','Greek yogurt with strawberries',[('greekyog',113,'½ cup plain Greek yogurt'),('strawberries',76,'½ cup strawberries')],2,'cold soft assembly american'),
 ('apple_pb','S','Apple with peanut butter',[('apple',182,'1 medium apple'),('pb',16,'1 Tbsp peanut butter')],2,'assembly crunchy budget american'),
 ('banana_pb','S','Banana with peanut butter',[('banana',118,'1 banana'),('pb',16,'1 Tbsp peanut butter')],1,'assembly soft budget american'),
 ('egg_crackers','S','Boiled egg and whole-grain crackers',[('egg',50,'1 boiled egg'),('crackers',20,'5 small crackers')],2,'assembly budget american'),
 ('kiwi_seeds','S','Two kiwis and pumpkin seeds',[('kiwi',138,'2 green kiwis'),('pumpkinseeds',28,'¼ cup pumpkin seeds')],3,'assembly crunchy american'),
 ('almond_grapes','S','Almonds and grapes',[('almonds',28,'23 almonds'),('grapes',76,'½ cup grapes')],1,'assembly crunchy american'),
 ('hummus_carrots','S','Hummus with carrots',[('hummus',60,'¼ cup hummus'),('carrotsraw',61,'½ cup carrot sticks')],2,'assembly crunchy budget mediterranean'),
 ('chia_pudding','S B','Chia pudding with raspberries',[('soymilk',122,'½ cup fortified soy milk'),('chia',24,'2 Tbsp chia seeds'),('raspberries',62,'½ cup raspberries')],5,'cold soft mixed american'),
 ('ricecake_almond','S','Rice cakes with almond butter',[('ricecake',18,'2 plain rice cakes'),('almondbutter',16,'1 Tbsp almond butter')],2,'assembly crunchy american'),
 ('edamame','S','Warm edamame',[('edamame',78,'½ cup shelled edamame')],4,'warm assembly eastasian budget'),
 ('soft_smoothie','S B','Peanut butter banana smoothie',[('greekyog',113,'½ cup plain Greek yogurt'),('milk1',122,'½ cup 1% milk'),('banana',59,'½ banana'),('pb',16,'1 Tbsp peanut butter')],4,'cold soft assembly budget american'),
 ('tuna_crackers','S','Tuna with whole-grain crackers',[('tuna',57,'2 oz light tuna'),('crackers',20,'5 small crackers')],3,'assembly smelly budget american'),
 ('berries_popcorn','S','Blueberries and unsalted popcorn',[('blueberries',74,'½ cup blueberries'),('popcorn',16,'2 cups air-popped popcorn, no salt')],4,'assembly crunchy budget american'),
 ('strawberry_ricecake','S','Strawberries and plain rice cakes',[('strawberries',76,'½ cup strawberries'),('ricecake',18,'2 plain rice cakes, no salt')],2,'assembly crunchy budget american'),
 ('applesauce_toast','S','Applesauce and toast with olive oil',[('applesauce',122,'½ cup unsweetened applesauce'),('whitebread',35,'1 slice toast'),('oliveoil',5,'1 tsp olive oil')],3,'soft plain budget american'),
 ('prunes_walnuts','S','Prunes and walnuts',[('prunes',34,'4 prunes'),('walnuts',14,'2 Tbsp walnuts')],1,'assembly budget american'),
 ('peach_cottage','S','Cottage cheese with peaches',[('cottage',113,'½ cup cottage cheese'),('peach',75,'½ cup peaches')],2,'cold soft assembly budget american'),
 ('raita','S','Small bowl of yogurt with cucumber',[('yogurt',123,'½ cup plain yogurt'),('cucumber',52,'½ cup cucumber')],4,'cold soft assembly budget southasian'),
]
IDX = dict(kcal=3,protein=4,fat=5,carbs=7,fiber=8,calcium=10,iron=11,magnesium=12,phosphorus=13,potassium=14,sodium=15,zinc=16,copper=17,
           selenium=19,vitc=20,b1=21,b2=22,b3=23,b6=25,folate=29,choline=30,b12=31,vitd=42)
DEC = dict(iron=1,zinc=1,copper=2,b1=2,b2=2,b3=1,b6=2,b12=1,omega=2)

def main(path):
    rows = {}
    for line in open(path, encoding='latin-1'):
        r = line.rstrip('\r\n').split('^'); rows[r[0].strip('~')] = r
    num = lambda r, i: float(r[i]) if r[i] else 0.0
    meals = []
    for mid, slots, name, ings, mins, tags in M:
        tot = {k: 0.0 for k in IDX}; tot['omega'] = 0.0; avoid = set()
        for key, g, _ in ings:
            ndb, tg = F[key]; r = rows[ndb]
            for k, i in IDX.items(): tot[k] += (CALCIUM[key] if k == 'calcium' and key in CALCIUM else num(r, i)) * g / 100
            tot['omega'] += EPADHA.get(key, 0) * g / 100
            avoid |= set(tg.split())
        n = {k: round(v, DEC.get(k, 0)) if DEC.get(k, 0) else round(v) for k, v in tot.items()}
        meals.append(dict(id=mid, slots=slots.split(), name=name, items=[w for _, _, w in ings], foods=[k for k, _, _ in ings], minutes=mins,
                          tags=tags.split(), avoid=sorted(avoid), n=n))
    out = pathlib.Path(__file__).resolve().parents[2] / 'BHWcrewOS-latest/provider/nutrition-food-data.mjs'
    body = ",\n".join("  " + json.dumps(m, ensure_ascii=False, separators=(',', ':')) for m in meals)
    out.write_text("// Generated by tools/nutrition-food-data/build.py from USDA SR28 values. Do not edit by hand.\n"
                   "// n = nutrition for one serving. Units: kcal, g (protein, fat, carbs, fiber, omega = EPA + DHA), mg, and mcg for selenium, folate (DFE) and b12; vitd in IU.\n"
                   "export const MEALS = Object.freeze([\n" + body + "\n]);\n", encoding='utf-8')
    for k in sorted(F):
        assert F[k][0] in rows, k
    print(len(meals), 'meals')
    for m in meals: print(f"{m['id']:20} {m['n']['kcal']:4} kcal {m['n']['protein']:3} P {m['n']['fiber']:3} fib {m['n']['potassium']:5} K {m['n']['phosphorus']:4} Ph {m['n']['sodium']:4} Na  Fe {m['n']['iron']} Mg {m['n']['magnesium']}")
if __name__ == '__main__': main(sys.argv[1])
