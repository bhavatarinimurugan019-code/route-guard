
import os
from dotenv import load_dotenv
from supabase import create_client

load_dotenv()

_supabase_client = None


def get_connection():
    global _supabase_client

    if _supabase_client is None:
        url = os.getenv("SUPABASE_URL")
        key = os.getenv("SUPABASE_KEY")

        if not url or not key:
            raise RuntimeError(
                "SUPABASE_URL or SUPABASE_KEY is missing in .env"
            )

        _supabase_client = create_client(url, key)

    return _supabase_client


def initialize_database():
    client = get_connection()
    client.table("journeys").select("id").limit(1).execute()
    print("RouteGuard Supabase connection successful.")


if __name__ == "__main__":
    initialize_database()
