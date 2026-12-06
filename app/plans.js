/* Pairpace training plans for doubles fitness racing.
   General guidance for healthy adults, not personal coaching or medical advice.
   Each week has four sessions. Both partners do every session; the "together"
   one is done side by side. Weights: train at your race category's weights
   from the Race tab once technique is solid. */
(() => {
  "use strict";

  // kind matches the app's session types: run, stations, strength, simulation
  const W = (phase, focus, s) => ({ phase, focus, sessions: s });
  const S = (kind, title, mins, detail, together) => ({ kind, title, mins, detail, together: !!together });

  const WEEKS12 = [
    W("Base", "Build the habit and learn the stations", [
      S("run", "6 × 400 m intervals", 35, "Warm up 10 min easy. Run 6 × 400 m hard but controlled, 90 s walk between. Cool down 5 min."),
      S("stations", "Station technique circuit", 40, "3 rounds, easy effort: 250 m SkiErg, 15 wall balls, 20 m sandbag lunges, 2 light sled pushes. Focus on form, not speed."),
      S("run", "Easy run", 30, "30 min at a pace where you can chat. Keep it easy; this builds your engine."),
      S("simulation", "Partner circuit", 45, "Together: 3 rounds of 1 km run side by side, then split 500 m row and 30 wall balls between you. Practise swapping fast.", true)
    ]),
    W("Base", "More volume, still easy", [
      S("run", "8 × 400 m intervals", 40, "Warm up. 8 × 400 m at the same pace as last week, 90 s walk between."),
      S("stations", "Sleds and carries", 40, "Sled push and pull, 6 lengths each at moderate weight. Farmers carry 4 × 50 m. Burpee broad jumps 4 × 10 m."),
      S("run", "Easy run", 35, "35 min easy, chatty pace."),
      S("simulation", "Partner circuit", 50, "Together: 4 rounds of 1 km run, then split 500 m SkiErg and 20 m burpee broad jumps.", true)
    ]),
    W("Base", "Longer intervals and strength", [
      S("run", "5 × 800 m intervals", 40, "Warm up. 5 × 800 m at a strong, steady pace, 2 min walk or jog between."),
      S("strength", "Lower body and pull strength", 45, "3 × 8 goblet or back squats, 3 × 8 deadlifts, 3 × 10 bent-over rows, 3 × 12 walking lunges. Leave 2 reps in the tank."),
      S("run", "Easy run", 40, "40 min easy."),
      S("simulation", "Handover practice", 45, "Together: visit each station for 2 min, swapping every 30 s. Get your swaps under 3 seconds.", true)
    ]),
    W("Base", "Lighter week to recover", [
      S("run", "4 × 400 m strides", 25, "Easy warm up, then 4 × 400 m quick but relaxed. Lighter week: don't push."),
      S("stations", "Light technique", 30, "2 easy rounds of all 8 stations at low weight or reps. Smooth and tidy."),
      S("run", "Easy run", 30, "30 min easy."),
      S("simulation", "Easy run and plan chat", 40, "Together: 5 km easy run side by side. Afterwards, open the Race tab and agree your station splits.", true)
    ]),
    W("Build", "Race pace running", [
      S("run", "5 × 1 km at race pace", 45, "Warm up. 5 × 1 km at your target race run pace (see the Pacer), 90 s rest."),
      S("stations", "Race-weight sleds", 45, "Sled push and pull at your race weight: 4 × 25 m each, rest as needed. Then 3 × 20 wall balls."),
      S("run", "Tempo run", 35, "10 min easy, 20 min comfortably hard, 5 min easy."),
      S("simulation", "Half simulation: stations 1–4", 50, "Together: 4 × (1 km run + station) for SkiErg, sled push, sled pull, burpee broad jumps, using your planned splits.", true)
    ]),
    W("Build", "Running on tired legs", [
      S("run", "6 × 1 km at race pace", 50, "6 × 1 km at race pace, 90 s rest."),
      S("stations", "Compromised running", 45, "4 rounds: 500 m row hard, then straight into 1 km run. Learn how the first minute feels."),
      S("run", "Long easy run", 50, "50 min easy."),
      S("simulation", "Half simulation: stations 5–8", 50, "Together: 4 × (1 km run + station) for row, farmers carry, sandbag lunges, wall balls, with your splits.", true)
    ]),
    W("Build", "Bigger blocks", [
      S("run", "4 × 1.5 km", 45, "4 × 1.5 km just quicker than race pace, 2 min rest."),
      S("stations", "Lunges and wall balls", 40, "100 m sandbag lunges then 100 wall balls, split however you like. Note your time."),
      S("run", "Tempo run", 40, "10 min easy, 25 min comfortably hard, 5 min easy."),
      S("simulation", "Full simulation at 80%", 75, "Together: the full race at 80% effort. 8 × 1 km + all 8 stations with your splits. Log your time.", true)
    ]),
    W("Build", "Lighter week to recover", [
      S("run", "4 × 800 m", 30, "4 × 800 m relaxed and smooth, 2 min rest."),
      S("stations", "Light technique", 30, "2 easy rounds of all stations. Fix anything that felt messy last week."),
      S("run", "Easy run", 35, "35 min easy."),
      S("simulation", "Splits review", 40, "Together: 30 min easy circuit, then check your simulation notes. Adjust your splits in the Race tab.", true)
    ]),
    W("Peak", "Sharpen race pace", [
      S("run", "6 × 1 km at goal pace", 50, "6 × 1 km at goal pace, only 60 s rest."),
      S("stations", "Heavy sleds and carries", 45, "Race-weight sled push and pull 4 × 25 m, farmers carry 4 × 50 m, all with short rests."),
      S("run", "Long easy run", 55, "55 min easy."),
      S("simulation", "Full race simulation", 80, "Together: full race at race pace. Use the Pacer targets for each station. Log your time.", true)
    ]),
    W("Peak", "Race-specific endurance", [
      S("run", "3 × 2 km", 45, "3 × 2 km at race pace, 2 min rest."),
      S("stations", "Station to run repeats", 50, "6 rounds: any station (your share of it), then straight into 1 km run."),
      S("run", "Tempo run", 40, "10 min easy, 25 min comfortably hard, 5 min easy."),
      S("simulation", "Transitions focus", 60, "Together: half simulation, focusing on fast swaps and moving straight from station to run.", true)
    ]),
    W("Taper", "Cut back, stay sharp", [
      S("run", "4 × 1 km at race pace", 35, "4 × 1 km at race pace, 2 min rest. Should feel controlled."),
      S("stations", "Short and sharp", 30, "2 rounds of all stations at race weight, short sets, lots of rest."),
      S("run", "Easy run", 35, "35 min easy."),
      S("simulation", "Half simulation at race pace", 45, "Together: 4 × (1 km run + station) at race pace. Then stop. You're nearly there.", true)
    ]),
    W("Race week", "Rest and race", [
      S("run", "Shakeout with strides", 20, "Early in the week: 15 min easy plus 4 × 20 s quick strides."),
      S("stations", "Light movement", 20, "Mid-week: 1 easy round of the stations, very light. Mobility and stretching."),
      S("run", "Pre-race jog", 15, "Day before: 15 min very easy jog. Sleep, eat and hydrate well."),
      S("simulation", "Race day!", 90, "Together: race it as one. Stick to your splits and the Pacer. Log your result here afterwards.", true)
    ])
  ];

  const PLANS = {
    "12wk": { id: "12wk", name: "12-week plan", blurb: "Best if you're starting out or have 3 months to your race.", weeks: WEEKS12 },
    "8wk": { id: "8wk", name: "8-week plan", blurb: "For pairs who already run and train. Starts at the Build phase.", weeks: WEEKS12.slice(4) }
  };

  window.PAIRPACE_PLANS = PLANS;
})();
