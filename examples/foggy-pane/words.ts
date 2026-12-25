/** The plurals and other forms that no rule gives. */
export const plurals: Readonly<Record<string, readonly string[]>> = {
  bookshelf: ["bookshelves"],
  cactus: ["cacti"],
  eyeglasses: ["eyeglass"],
  octopus: ["octopi"],
  snowman: ["snowmen"],
};
/** Things that a finger can draw. Only the host reads this list. */
export const words: readonly string[] = `
acorn, airplane, alarm clock, anchor, ant hill, apple tree, astronaut, avocado, backpack, balloon, banana,
barbecue, basket, bathtub, beach ball, beehive, bicycle, birdhouse, birthday cake, bonfire, bookshelf, bow tie,
bridge, broccoli, broom, bucket, butterfly, cactus, camel, camera, campfire, candle, carousel, carrot, castle,
caterpillar, chandelier, cheese, cherry, chess board, chimney, compass, cowboy, crab, crocodile, crown, cupcake,
diamond, dinosaur, dolphin, doorbell, dragon, dragonfly, drum kit, eagle, elephant, elevator, envelope,
eyeglasses, feather, ferris wheel, fireworks, fishing rod, flamingo, flashlight, flower pot, football, fountain,
giraffe, glove, goldfish, grapes, guitar, hammer, hammock, hedgehog, helicopter, honey jar, hot air balloon,
hot dog, hourglass, ice cream, igloo, island, jellyfish, juggler, kangaroo, kettle, keyhole, kite, koala,
ladder, ladybird, lamp post, lemonade, lighthouse, lobster, lollipop, mailbox, mermaid, microphone, moustache,
mountain, mushroom, necklace, octopus, orchestra, ostrich, palm tree, pancakes, parachute, peacock, penguin,
pineapple, pirate ship, pizza, playground, popcorn, pretzel, pumpkin, pyramid, rainbow, raincoat, robot,
rocket, roller coaster, sailboat, sandcastle, sandwich, saxophone, scarecrow, scissors, seahorse, shark,
shopping cart, skateboard, skeleton, sleeping bag, snail, snowflake, snowman, spider web, spaghetti, squirrel,
stairs, strawberry, submarine, suitcase, sunflower, surfboard, swan, swimming pool, teapot, telescope, tent,
toothbrush, toaster, tornado, tractor, traffic light, treasure chest, treehouse, trumpet, turtle, umbrella,
unicorn, vampire, violin, volcano, waterfall, watering can, watermelon, whale, wheelbarrow, windmill, witch,
wizard, zebra`
  .split(",")
  .map(word => word.trim().replace(/\s+/g, " "));
