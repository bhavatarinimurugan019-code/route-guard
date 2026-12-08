
import os
from openai import OpenAI
from dotenv import load_dotenv

load_dotenv()


def generate_journey_summary(journey_data):

    api_key = os.getenv("OPENAI_API_KEY")

    if not api_key:
        return {
            "error": "OpenAI API key is not configured."
        }

    try:
        client = OpenAI(api_key=api_key)

        prompt = f"""
        You are RouteGuard's journey analysis assistant.

        Analyze the following journey information:

        {journey_data}

        Provide:
        1. Journey summary
        2. Recorded route deviations
        3. GPS observations
        4. Recommendations for the fleet administrator

        Rules:
        - Use only the supplied information.
        - Do not invent missing data.
        - Do not control navigation.
        - Do not override safety decisions.
        """

        response = client.responses.create(
            model=os.getenv("OPENAI_MODEL", "gpt-5"),
            input=prompt
        )

        return {
            "summary": response.output_text
        }

    except Exception as error:
        return {
            "error": str(error)
        }
