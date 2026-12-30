from django.http import HttpRequest, HttpResponseBadRequest
from graphene_django.views import GraphQLView, HttpError


class LabAPI(GraphQLView):
    """Takes JSON only. Other websites can't make your browser send that, so this API is safe
    without Django's CSRF tokens. It has no sign-in and no cookies either.
    """

    def parse_body(self, request: HttpRequest) -> dict:
        if request.method == "POST" and self.get_content_type(request) != "application/json":
            raise HttpError(HttpResponseBadRequest("Send the query as application/json."))
        return super().parse_body(request)
