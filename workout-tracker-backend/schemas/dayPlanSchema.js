// schemas/dayPlanSchema.js

exports.dayPlanJsonSchema = {
  name: "day_plan_v1",
  schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      version: { type: "string", enum: ["DAY_PLAN v1"] },
      date: { type: "string" }, // yyyy-mm-dd, validierst du notfalls selbst
      status: { type: "string", enum: ["planned", "updated"] },
      gym: {
        type: "object",
        additionalProperties: false,
        properties: {
          planned: { type: "boolean" },
          start_time: { type: "string" }, // "HH:MM"
          session_type: { type: "string" },
          targets: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              properties: {
                exercise: { type: "string" },
                sets: { type: "string" },   // z.B. "4x6-8" oder "4"
                load: { type: "string" },   // z.B. "24kg", "Machine Stack-2"
                RIR: { type: "string" },    // "1-2"
                tempo: { type: "string" }   // "3010"
              },
              required: ["exercise", "sets", "load", "RIR", "tempo"]
            }
          }
        },
        required: ["planned", "start_time", "session_type", "targets"]
      },
      ride: {
        type: "object",
        additionalProperties: false,
        properties: {
          planned: { type: "boolean" },
          window: { type: "string" }, // "HH:MM-HH:MM"
          type: { type: "string" },
          targets: {
            type: "object",
            additionalProperties: false,
            properties: {
              duration_min: { type: "number" },
              NP_W: { type: "number" },
              cadence_rpm: { type: "number" },
              HR_drift_max_pct: { type: "number" },
              RPE: { type: "number" }
            },
            required: [
              "duration_min",
              "NP_W",
              "cadence_rpm",
              "HR_drift_max_pct",
              "RPE"
            ]
          }
        },
        required: ["planned", "window", "type", "targets"]
      },
      nutrition: {
        type: "object",
        additionalProperties: false,
        properties: {
          pre_gym: {
            type: "object",
            additionalProperties: false,
            properties: {
              desc: { type: "string" },
              examples: {
                type: "array",
                items: { type: "string" },
                minItems: 1
              }
            },
            required: ["desc", "examples"]
          },
          lunch_hint: {
            type: "object",
            additionalProperties: false,
            properties: {
              canteen: { type: "string" },
              tips: {
                type: "array",
                items: { type: "string" },
                minItems: 1
              }
            },
            required: ["canteen", "tips"]
          },
          day_targets: {
            type: "object",
            additionalProperties: false,
            properties: {
              protein_g: { type: "number" },
              carbs_g: { type: "number" },
              fat_g: { type: "number" },
              notes: { type: "string" }
            },
            required: ["protein_g", "carbs_g", "fat_g", "notes"]
          }
        },
        required: ["pre_gym", "lunch_hint", "day_targets"]
      },
      supps: {
        type: "object",
        additionalProperties: false,
        properties: {
          creatine_5g: { type: "boolean" },
          citrulline_malat: { type: "boolean" },
          caffeine: { type: "boolean" }
        },
        required: ["creatine_5g", "citrulline_malat", "caffeine"]
      },
      plan_notes: { type: "string" }
    },
    required: [
      "version",
      "date",
      "status",
      "gym",
      "ride",
      "nutrition",
      "supps",
      "plan_notes"
    ]
  },
  strict: true
};
