const appDatabase = db.getSiblingDB("viralens_db");
appDatabase.createUser({
  user: "viralens_app",
  pwd: process.env.MONGODB_APP_PASSWORD,
  roles: [{ role: "readWrite", db: appDatabase.getName() }],
});
