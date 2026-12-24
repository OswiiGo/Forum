ALTER TABLE topics ADD COLUMN required_plan_id INTEGER REFERENCES payment_plans(id);
